/* Native macOS offline CardSurface host (WKWebView + UiOverlayMetalView protocol).
 * Compiled with: -std=c23 -fobjc-arc -Wall -Wextra
 * Zero pkg/objc dependency; exposes POD C ABI only.
 */
#include "../platform_abi.h"

#include <math.h>
#include <os/lock.h>
#include <string.h>

#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <QuartzCore/QuartzCore.h>
#import <WebKit/WebKit.h>

/* AppKit owns the view and open/save panels natively. */
int32_t recolo_mac_surface_desktop_init(uint32_t tick) { (void)tick; return 2; }
/* GUI preferences and picker labels are accessed by the desktop event loop.
 * Changing the language does not modify the user's content or templates. */
static bool g_chinese = true;
static bool g_reduced_motion = false;
void recolo_mac_surface_preferences(uint8_t chinese, uint8_t reduced_motion) {
    g_chinese = chinese != 0;
    g_reduced_motion = reduced_motion != 0;
}
uint8_t recolo_mac_surface_chinese(void) { return g_chinese; }
int32_t recolo_mac_surface_take_frame(uint64_t *m, size_t n) { (void)m; (void)n; return 0; }
int32_t recolo_mac_surface_choose(uint32_t p, const char *s, const char *d, uint8_t *v, size_t n) {
    (void)p; (void)s; (void)d; (void)v; (void)n;
    return RECOLO_PLAT_ERR_UNSUPPORTED;
}

#if !__has_feature(objc_arc)
#error "pkg/platform_mac/mac/surface_mac.m must be compiled with -fobjc-arc"
#endif

#define RECOLO_KEY_RING_CAP 64u

/* Weak fallback stubs for standalone `recolo.platform.mac` unit tests where Blood's
 * `ui` native macOS host (`shell_mac.m`) is not linked. In `recolo.app.main`, `ld64`
 * overrides these with Blood `ui`'s strong definitions while the direct calls prevent
 * `--lto full` / `-dead_strip` from stripping them.
 */
__attribute__((weak)) void *blood_mac_nswindow(uint64_t host) {
    (void)host;
    return NULL;
}

__attribute__((weak)) uint64_t blood_mac_set_external_texture(
    uint64_t host, uint64_t slot, uint64_t kind, uint64_t object, uint64_t flags
) {
    (void)host;
    (void)slot;
    (void)kind;
    (void)object;
    (void)flags;
    return 0uLL;
}

@interface RecoloAssetScheme : NSObject <WKURLSchemeHandler>
@property(nonatomic, strong, nullable) NSURL *vaultMediaRoot;
@property(nonatomic, strong, nullable) NSURL *katexRoot;
@end

@interface RecoloNavigation : NSObject <WKNavigationDelegate>
@end

@interface RecoloKeyBridge : NSObject <WKScriptMessageHandler>
@end

/* Keep typing and IME composition in the native answer field even over a
 * visible card. CSS pointer-events alone cannot prevent an NSView from
 * becoming first responder. */
@interface RecoloCardWebView : WKWebView
@property(nonatomic) BOOL acceptsCardInput;
@end

@implementation RecoloCardWebView
- (NSView *)hitTest:(NSPoint)point {
    return self.acceptsCardInput ? [super hitTest:point] : nil;
}
- (BOOL)acceptsFirstResponder {
    return self.acceptsCardInput && [super acceptsFirstResponder];
}
@end

static os_unfair_lock g_key_lock = OS_UNFAIR_LOCK_INIT;
static os_unfair_lock g_surface_lock = OS_UNFAIR_LOCK_INIT;
static int32_t g_key_ring[RECOLO_KEY_RING_CAP];
static uint32_t g_key_head = 0u;
static uint32_t g_key_tail = 0u;

static uint64_t g_host_handle = 0uLL;
static __weak NSWindow *g_window = nil;
static __weak NSView *g_metal_view = nil;
static __weak NSView *g_overlay_metal_view = nil;
static RecoloCardWebView *g_webview = nil;
static WKContentRuleList *g_content_rule_list = nil;
static NSURL *g_vault_media_root = nil;
static NSURL *g_katex_root = nil;
static uint32_t g_slot = 0u;
static uint64_t g_doc_rev = 0uLL;
static uint64_t g_document_id = 0;
static BOOL g_visible = NO;
static BOOL g_interactive = NO;
static BOOL g_modal_blocked = NO;
static BOOL g_dark_mode = YES;
static RecoloAssetScheme *g_assets = nil;
static RecoloNavigation *g_navigation = nil;
static RecoloKeyBridge *g_keys = nil;
static NSString *g_last_doc = nil;
static NSURL *g_last_base_url = nil;
static NSString *g_next_face = nil;

static void recolo_on_main_sync(dispatch_block_t block) {
    if ([NSThread isMainThread]) {
        block();
    } else {
        dispatch_sync(dispatch_get_main_queue(), block);
    }
}

static NSURL *recolo_copy_vault_media_root(void) {
    os_unfair_lock_lock(&g_surface_lock);
    NSURL *root = g_vault_media_root;
    os_unfair_lock_unlock(&g_surface_lock);
    return root;
}

static NSURL *recolo_copy_katex_root(void) {
    os_unfair_lock_lock(&g_surface_lock);
    NSURL *root = g_katex_root;
    os_unfair_lock_unlock(&g_surface_lock);
    return root;
}

static void recolo_key_ring_push(int32_t key_code) {
    if (key_code <= RECOLO_KEY_NONE || key_code > RECOLO_KEY_LAST) {
        return;
    }
    os_unfair_lock_lock(&g_key_lock);
    uint32_t next_tail = (g_key_tail + 1u) % RECOLO_KEY_RING_CAP;
    if (next_tail == g_key_head) {
        g_key_head = (g_key_head + 1u) % RECOLO_KEY_RING_CAP;
    }
    g_key_ring[g_key_tail] = key_code;
    g_key_tail = next_tail;
    os_unfair_lock_unlock(&g_key_lock);
}

static int32_t recolo_key_ring_pop(void) {
    int32_t out = RECOLO_KEY_NONE;
    os_unfair_lock_lock(&g_key_lock);
    if (g_key_head != g_key_tail) {
        out = g_key_ring[g_key_head];
        g_key_head = (g_key_head + 1u) % RECOLO_KEY_RING_CAP;
    }
    os_unfair_lock_unlock(&g_key_lock);
    return out;
}

static void recolo_key_ring_clear(void) {
    os_unfair_lock_lock(&g_key_lock);
    g_key_head = 0u;
    g_key_tail = 0u;
    os_unfair_lock_unlock(&g_key_lock);
}

static BOOL recolo_safe_relative_path(NSString *path) {
    if (path == nil || path.length == 0) return NO;
    const unichar nul = 0;
    NSString *nulStr = [NSString stringWithCharacters:&nul length:1];
    if ([path hasPrefix:@"/"] || [path containsString:@"\\"] || [path rangeOfString:nulStr].location != NSNotFound) {
        return NO;
    }
    NSArray<NSString *> *parts = [path componentsSeparatedByString:@"/"];
    for (NSString *part in parts) {
        if (part.length == 0 || [part isEqualToString:@"."] || [part isEqualToString:@".."]) {
            return NO;
        }
    }
    return YES;
}

static NSString *recolo_mime_for_extension(NSString *ext) {
    NSString *lower = ext.lowercaseString ?: @"";
    if ([lower isEqualToString:@"png"]) return @"image/png";
    if ([lower isEqualToString:@"jpg"] || [lower isEqualToString:@"jpeg"]) return @"image/jpeg";
    if ([lower isEqualToString:@"gif"]) return @"image/gif";
    if ([lower isEqualToString:@"webp"]) return @"image/webp";
    if ([lower isEqualToString:@"svg"]) return @"image/svg+xml";
    if ([lower isEqualToString:@"mp3"]) return @"audio/mpeg";
    if ([lower isEqualToString:@"m4a"] || [lower isEqualToString:@"aac"]) return @"audio/mp4";
    if ([lower isEqualToString:@"wav"]) return @"audio/wav";
    if ([lower isEqualToString:@"flac"]) return @"audio/flac";
    if ([lower isEqualToString:@"opus"] || [lower isEqualToString:@"ogg"]) return @"audio/ogg";
    if ([lower isEqualToString:@"css"]) return @"text/css";
    if ([lower isEqualToString:@"js"]) return @"application/javascript";
    if ([lower isEqualToString:@"woff2"]) return @"font/woff2";
    if ([lower isEqualToString:@"woff"]) return @"font/woff";
    if ([lower isEqualToString:@"ttf"]) return @"font/ttf";
    return @"application/octet-stream";
}

static NSURL *recolo_existing_dir_url(NSURL *candidate) {
    if (candidate == nil) return nil;
    NSURL *resolved = candidate.URLByStandardizingPath.URLByResolvingSymlinksInPath;
    if (resolved == nil || resolved.path.length == 0) return nil;
    BOOL isDir = NO;
    if ([[NSFileManager defaultManager] fileExistsAtPath:resolved.path isDirectory:&isDir] && isDir) {
        return resolved;
    }
    return nil;
}

/* Formula code is executable. Never search the caller's working directory.
 * Packaged applications use their resources. The acceptance harness stages
 * a private copy next to loose executables built outside this checkout. */
static NSURL *recolo_complete_katex(NSURL *candidate) {
    NSURL *root = recolo_existing_dir_url(candidate);
    if (root == nil) return nil;
    NSFileManager *fs = [NSFileManager defaultManager];
    for (NSString *file in @[@"katex.min.css", @"katex.min.js", @"fonts/KaTeX_Main-Regular.woff2"]) {
        NSURL *url = [root URLByAppendingPathComponent:file isDirectory:NO];
        NSDictionary *info = [fs attributesOfItemAtPath:url.path error:nil];
        if (![info[NSFileType] isEqualToString:NSFileTypeRegular] ||
            [info[NSFileSize] unsignedLongLongValue] == 0) return nil;
    }
    return root;
}

static NSURL *recolo_loose_katex(NSURL *executable) {
    if (!executable.isFileURL) return nil;
    NSURL *folder = executable.URLByResolvingSymlinksInPath.URLByDeletingLastPathComponent;
    NSURL *nextToBinary = recolo_complete_katex(
        [folder URLByAppendingPathComponent:@"Recolo.resources/katex" isDirectory:YES]);
    if (nextToBinary != nil) return nextToBinary;
    NSFileManager *fs = [NSFileManager defaultManager];
    for (unsigned i = 0; i < 8 && folder != nil; ++i) {
        if ([fs fileExistsAtPath:[folder URLByAppendingPathComponent:@"workspace.blood"].path] &&
            [fs fileExistsAtPath:[folder URLByAppendingPathComponent:@"pkg/platform_mac/package.blood"].path]) {
            return recolo_complete_katex([folder URLByAppendingPathComponent:@"assets/katex" isDirectory:YES]);
        }
        NSURL *parent = folder.URLByDeletingLastPathComponent;
        if ([parent.path isEqualToString:folder.path]) break;
        folder = parent;
    }
    return nil;
}

static NSURL *recolo_resolve_katex_root(void) {
    NSURL *configured = recolo_copy_katex_root();
    if (configured != nil) return recolo_complete_katex(configured);
    NSBundle *bundle = NSBundle.mainBundle;
    if ([bundle.bundleURL.pathExtension.lowercaseString isEqualToString:@"app"]) {
        return recolo_complete_katex([bundle URLForResource:@"katex" withExtension:nil]);
    }
    NSString *envDir = NSProcessInfo.processInfo.environment[@"RECOLO_KATEX_DIR"];
    if (envDir.isAbsolutePath) {
        NSURL *root = recolo_complete_katex([NSURL fileURLWithPath:envDir isDirectory:YES]);
        if (root != nil) return root;
    }
    return recolo_loose_katex(bundle.executableURL);
}

static NSData *recolo_read_confined_file(
    NSURL *rootDir,
    NSString *relPath,
    NSString *__autoreleasing *outMime,
    NSString *__autoreleasing *outEncoding,
    NSInteger *outErrCode
) {
    if (!recolo_safe_relative_path(relPath) || rootDir == nil) {
        if (outErrCode != NULL) *outErrCode = 3;
        return nil;
    }
    NSURL *rootResolved = rootDir.URLByResolvingSymlinksInPath;
    NSString *rootPath = rootResolved.path ?: @"";
    if (rootPath.length == 0) {
        if (outErrCode != NULL) *outErrCode = 4;
        return nil;
    }
    NSString *rootPrefix = [rootPath hasSuffix:@"/"] ? rootPath : [rootPath stringByAppendingString:@"/"];
    NSURL *candidate = [rootResolved URLByAppendingPathComponent:relPath isDirectory:NO];
    NSURL *resolved = candidate.URLByResolvingSymlinksInPath;
    if (resolved == nil || resolved.path == nil || ![resolved.path hasPrefix:rootPrefix]) {
        if (outErrCode != NULL) *outErrCode = 4;
        return nil;
    }
    NSData *data = [NSData dataWithContentsOfURL:resolved];
    if (data == nil) {
        if (outErrCode != NULL) *outErrCode = 5;
        return nil;
    }
    NSString *mime = recolo_mime_for_extension(resolved.pathExtension);
    if (outMime != NULL) *outMime = mime;
    if (outEncoding != NULL) {
        if ([mime isEqualToString:@"text/css"] || [mime isEqualToString:@"application/javascript"]) {
            *outEncoding = @"utf-8";
        } else {
            *outEncoding = nil;
        }
    }
    return data;
}

static NSString *recolo_bundle_css(void) {
    return
        @":root {\n"
        @"  color-scheme: light;\n"
        @"  --rc-bg: #ffffff;\n"
        @"  --rc-fg: #232220;\n"
        @"  --rc-muted: #666460;\n"
        @"  --rc-border: rgba(60, 60, 67, 0.18);\n"
        @"  --rc-accent: #9f4120;\n"
        @"  --rc-code-bg: rgba(120, 120, 128, 0.12);\n"
        @"  --rc-cloze-bg: rgba(0, 122, 255, 0.12);\n"
        @"  --rc-cloze-fg: #0060df;\n"
        @"  --rc-cloze-ring: rgba(0, 122, 255, 0.28);\n"
        @"  --rc-hint-bg: rgba(0, 122, 255, 0.06);\n"
        @"  --rc-good-bg: rgba(52, 199, 89, 0.16);\n"
        @"  --rc-good-fg: #1d7a3a;\n"
        @"  --rc-bad-bg: rgba(255, 59, 48, 0.14);\n"
        @"  --rc-bad-fg: #c4271d;\n"
        @"  --rc-missed-bg: rgba(120, 120, 128, 0.16);\n"
        @"  --rc-missed-fg: #6e6e73;\n"
        @"  --rc-selection: rgba(0, 122, 255, 0.22);\n"
        @"}\n"
        @":root[data-theme='dark'] {\n"
        @"  color-scheme: dark;\n"
        @"  --rc-bg: #272725;\n"
        @"  --rc-fg: #f7f6f3;\n"
        @"  --rc-muted: #c4c3bf;\n"
        @"  --rc-border: rgba(235, 235, 245, 0.16);\n"
        @"  --rc-accent: #ffae8b;\n"
        @"  --rc-code-bg: rgba(235, 235, 245, 0.10);\n"
        @"  --rc-cloze-bg: rgba(10, 132, 255, 0.22);\n"
        @"  --rc-cloze-fg: #8ec5ff;\n"
        @"  --rc-cloze-ring: rgba(10, 132, 255, 0.45);\n"
        @"  --rc-hint-bg: rgba(10, 132, 255, 0.10);\n"
        @"  --rc-good-bg: rgba(48, 209, 88, 0.20);\n"
        @"  --rc-good-fg: #6ee58c;\n"
        @"  --rc-bad-bg: rgba(255, 69, 58, 0.22);\n"
        @"  --rc-bad-fg: #ff8a80;\n"
        @"  --rc-missed-bg: rgba(235, 235, 245, 0.14);\n"
        @"  --rc-missed-fg: #a1a1a6;\n"
        @"  --rc-selection: rgba(10, 132, 255, 0.35);\n"
        @"}\n"
        @"html { -webkit-text-size-adjust: 100%; height: 100%; }\n"
        @"html, body {\n"
        @"  margin: 0; padding: 0; background: var(--rc-bg); color: var(--rc-fg);\n"
        @"  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', 'PingFang SC', 'Hiragino Sans GB', 'Helvetica Neue', sans-serif;\n"
        @"  font-size: 18px; line-height: 1.7; letter-spacing: -0.003em;\n"
        @"  -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;\n"
        @"}\n"
        @"body { min-height: 100%; display: flex; align-items: center; justify-content: center; }\n"
        @"::selection { background: var(--rc-selection); }\n"
        @"main.recolo-card { width: 100%; max-width: 720px; min-width: 0; margin: auto; padding: clamp(12px, 4vw, 32px); box-sizing: border-box; text-align: center; }\n"
        @".recolo-note-scope { color: var(--rc-fg); overflow-wrap: anywhere; word-break: normal; }\n"
        @".recolo-note-scope > :first-child { margin-top: 0; }\n"
        @".recolo-note-scope > :last-child { margin-bottom: 0; }\n"
        @".recolo-hint {\n"
        @"  margin: 14px 0; padding: 10px 14px; border-radius: 10px;\n"
        @"  background: var(--rc-hint-bg); border: 1px solid var(--rc-border);\n"
        @"  color: var(--rc-muted); font-size: 0.94em;\n"
        @"}\n"
        @".recolo-hint[open] { color: var(--rc-fg); }\n"
        @".recolo-hint > summary {\n"
        @"  cursor: pointer; font-weight: 600; color: var(--rc-accent);\n"
        @"  list-style: none; outline: none; user-select: none; -webkit-user-select: none;\n"
        @"}\n"
        @".recolo-hint > summary::-webkit-details-marker { display: none; }\n"
        @".recolo-hint > summary::before { content: '\\25B8'; display: inline-block; width: 1.1em; transition: transform 0.12s ease; }\n"
        @".recolo-hint[open] > summary::before { transform: rotate(90deg); }\n"
        @".recolo-hint[open] > summary { margin-bottom: 6px; }\n"
        @".typeGood, .typeBad, .typeMissed {\n"
        @"  display: inline-block; padding: 1px 6px; margin: 0 1px; border-radius: 6px;\n"
        @"  font-family: 'SF Mono', ui-monospace, Menlo, monospace; font-size: 0.92em; font-weight: 500;\n"
        @"  line-height: 1.5; letter-spacing: 0;\n"
        @"}\n"
        @".typeGood { background: var(--rc-good-bg); color: var(--rc-good-fg); }\n"
        @".typeBad { background: var(--rc-bad-bg); color: var(--rc-bad-fg); text-decoration: line-through; text-decoration-thickness: 1.5px; }\n"
        @".typeMissed { background: var(--rc-missed-bg); color: var(--rc-missed-fg); }\n"
        @"code#typeans { display: block; margin: 10px 0; padding: 8px 12px; text-align: center; }\n"
        @"h1, h2, h3, h4 { color: var(--rc-fg); margin: 0 0 12px 0; line-height: 1.25; font-weight: 650; letter-spacing: -0.015em; }\n"
        @"h1 { font-size: 1.7em; } h2 { font-size: 1.4em; } h3 { font-size: 1.15em; } h4 { font-size: 1em; }\n"
        @"p { margin: 0 0 14px 0; }\n"
        @"a { color: var(--rc-accent); text-decoration: none; }\n"
        @"strong, b { font-weight: 650; }\n"
        @"ul, ol { margin: 0 0 14px 0; padding-left: 1.5em; }\n"
        @"li { margin: 2px 0; }\n"
        @"table { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; margin: 12px 0; font-size: 0.95em; }\n"
        @"th, td { border: 1px solid var(--rc-border); padding: 6px 12px; }\n"
        @"th { background: var(--rc-code-bg); font-weight: 600; }\n"
        @"code, pre, kbd { font-family: 'SF Mono', ui-monospace, Menlo, monospace; background: var(--rc-code-bg); border-radius: 6px; }\n"
        @"code, kbd { padding: 2px 6px; font-size: 0.88em; letter-spacing: 0; }\n"
        @"pre { padding: 14px 16px; overflow-x: auto; border: 1px solid var(--rc-border); font-size: 0.86em; line-height: 1.55; margin: 0 0 14px 0; }\n"
        @"pre code { padding: 0; background: transparent; font-size: inherit; }\n"
        @"blockquote { margin: 14px 0; padding: 4px 16px; border-left: 3px solid var(--rc-accent); color: var(--rc-muted); }\n"
        @".recolo-cloze, .recolo-cloze-active, .recolo-cloze-reveal, .cloze {\n"
        @"  display: inline-block; padding: 0 8px; margin: 0 1px; border-radius: 999px;\n"
        @"  background: var(--rc-cloze-bg); color: var(--rc-cloze-fg);\n"
        @"  box-shadow: inset 0 0 0 1px var(--rc-cloze-ring); font-weight: 600; line-height: 1.55;\n"
        @"}\n"
        @".recolo-cloze-reveal { box-shadow: inset 0 0 0 1px var(--rc-good-fg); background: var(--rc-good-bg); color: var(--rc-good-fg); }\n"
        @".recolo-math-inline, .recolo-math-display, .math-inline, .math-display {\n"
        @"  font-family: 'STIX Two Math', 'Cambria Math', 'Times New Roman', serif;\n"
        @"  color: var(--rc-fg);\n"
        @"}\n"
        @".recolo-math-display, .math-display, .katex-display {\n"
        @"  display: block; text-align: center; margin: 1.1em 0; font-size: 1.1em;\n"
        @"  overflow-x: auto; overflow-y: hidden; padding: 2px 0;\n"
        @"}\n"
        @".katex { font-size: 1.06em; text-rendering: auto; }\n"
        @".katex-display > .katex { font-size: 1.12em; }\n"
        @"img, video { max-width: 100%; height: auto; border-radius: 10px; }\n"
        @"hr, hr.recolo-preview-sep { border: none; border-top: 1px solid var(--rc-border); margin: 22px 0; }\n"
        @".katex-display { overflow-x: auto; overflow-y: hidden; padding: 4px 0; }\n"
        @".recolo-math-display > .katex-display, .math-display > .katex-display { margin: 0; }\n"
        @":focus-visible { outline: 2px solid var(--rc-accent); outline-offset: 3px; }\n"
        @"@media (max-height: 240px) {\n"
        @"  main.recolo-card { padding: 6px 12px; } html, body { font-size: 16px; line-height: 1.5; }\n"
        @"  p { margin-bottom: 6px; } hr, hr.recolo-preview-sep { margin: 8px 0; }\n"
        @"  .recolo-math-display, .math-display { margin: 6px 0; padding: 0; }\n"
        @"  .katex-display { padding: 2px 0; }\n"
        @"}\n"
        @":root[data-motion='reduced'] .recolo-hint > summary::before { transition: none; }\n"
        @"@media (prefers-reduced-motion: reduce) { .recolo-hint > summary::before { transition: none; } }\n";
}

static NSString *recolo_bundle_math_js(void) {
    return
        @"(function(){\n"
        @"  function normalizeMath(el){\n"
        @"    if(!el) return;\n"
        @"    var t = el.textContent || '';\n"
        @"    t = t.replace(/\\\\frac\\{([^}]+)\\}\\{([^}]+)\\}/g, '($1)/($2)');\n"
        @"    t = t.replace(/\\\\times/g, '\\u00d7').replace(/\\\\cdot/g, '\\u00b7').replace(/\\\\pm/g, '\\u00b1');\n"
        @"    t = t.replace(/\\\\le/g, '\\u2264').replace(/\\\\ge/g, '\\u2265').replace(/\\\\ne/g, '\\u2260');\n"
        @"    t = t.replace(/\\\\alpha/g, '\\u03b1').replace(/\\\\beta/g, '\\u03b2').replace(/\\\\gamma/g, '\\u03b3');\n"
        @"    t = t.replace(/\\\\delta/g, '\\u03b4').replace(/\\\\pi/g, '\\u03c0').replace(/\\\\sigma/g, '\\u03c3');\n"
        @"    t = t.replace(/\\\\infty/g, '\\u221e').replace(/\\\\rightarrow/g, '\\u2192');\n"
        @"    el.textContent = t;\n"
        @"  }\n"
        @"  function renderNode(el){\n"
        @"    if(!el || el.getAttribute('data-recolo-math-rendered') === '1') return;\n"
        @"    var latex = el.getAttribute('data-latex');\n"
        @"    if (latex === null || latex === undefined) latex = el.textContent || '';\n"
        @"    var displayMode = el.classList.contains('recolo-math-display') || el.classList.contains('math-display');\n"
        @"    if (window.katex && typeof window.katex.render === 'function') {\n"
        @"      try {\n"
        @"        window.katex.render(latex, el, { displayMode: displayMode, throwOnError: false, strict: 'ignore' });\n"
        @"        el.setAttribute('data-recolo-math-rendered', '1');\n"
        @"        return;\n"
        @"      } catch (_err) {}\n"
        @"    }\n"
        @"    normalizeMath(el);\n"
        @"    el.setAttribute('data-recolo-math-rendered', '1');\n"
        @"  }\n"
        @"  function renderAll(){\n"
        @"    var nodes = document.querySelectorAll('.recolo-math-inline, .recolo-math-display, [data-latex], .math-inline, .math-display');\n"
        @"    for (var i = 0; i < nodes.length; i++) renderNode(nodes[i]);\n"
        @"  }\n"
        @"  window.recoloTypeset = renderAll;\n"
        @"  if (document.readyState === 'loading') {\n"
        @"    document.addEventListener('DOMContentLoaded', renderAll);\n"
        @"  } else {\n"
        @"    renderAll();\n"
        @"  }\n"
        @"})();\n";
}

/* This script is constant. WebKit receives the already-sanitized markup as a
 * separate argument only after a deliberate flip. No hidden answer in the
 * page, selection, or accessibility tree. The replacement and typesetting
 * run in one JS task and reuse the existing stylesheet, KaTeX and fonts. */
static NSString *recolo_flip_script(void) {
    return
        @"const root = document.documentElement;\n"
        @"const card = document.querySelector('body > main.recolo-card');\n"
        @"if (!card || document.readyState !== 'complete' || typeof window.recoloTypeset !== 'function' ||\n"
        @"    root.getAttribute('data-card-document') !== previous) return false;\n"
        @"const next = document.createElement('template');\n"
        @"next.innerHTML = markup;\n"
        @"window.getSelection()?.removeAllRanges();\n"
        @"card.replaceChildren(next.content);\n"
        @"root.setAttribute('data-card-document', identity);\n"
        @"window.recoloTypeset();\n"
        @"window.scrollTo(0, 0);\n"
        @"return true;\n";
}

@implementation RecoloAssetScheme

- (void)webView:(WKWebView *)webView startURLSchemeTask:(id<WKURLSchemeTask>)task {
    (void)webView;
    NSURLRequest *request = task.request;
    NSString *host = request.URL.host.lowercaseString ?: @"";
    NSString *rawPath = request.URL.path ?: @"";
    NSString *relPath = [rawPath hasPrefix:@"/"] ? [rawPath substringFromIndex:1] : rawPath;

    if (![host isEqualToString:@"bundle"] && ![host isEqualToString:@"media"] && ![host isEqualToString:@"katex"]) {
        [task didFailWithError:[NSError errorWithDomain:@"recolo.surface" code:2 userInfo:nil]];
        return;
    }

    NSData *body = nil;
    NSString *mime = @"application/octet-stream";
    NSString *encoding = nil;
    NSInteger errCode = 5;

    if ([host isEqualToString:@"bundle"]) {
        if ([relPath isEqualToString:@"recolo.css"] || relPath.length == 0) {
            body = [recolo_bundle_css() dataUsingEncoding:NSUTF8StringEncoding];
            mime = @"text/css";
            encoding = @"utf-8";
        } else if ([relPath isEqualToString:@"math-cloze.js"]) {
            body = [recolo_bundle_math_js() dataUsingEncoding:NSUTF8StringEncoding];
            mime = @"application/javascript";
            encoding = @"utf-8";
        } else if ([relPath hasPrefix:@"katex/"]) {
            NSString *katexRel = [relPath substringFromIndex:6];
            NSURL *katexRoot = self.katexRoot;
            body = recolo_read_confined_file(katexRoot, katexRel, &mime, &encoding, &errCode);
        } else {
            [task didFailWithError:[NSError errorWithDomain:@"recolo.surface" code:6 userInfo:nil]];
            return;
        }
    } else if ([host isEqualToString:@"katex"]) {
        NSURL *katexRoot = self.katexRoot;
        body = recolo_read_confined_file(katexRoot, relPath, &mime, &encoding, &errCode);
    } else {
        NSURL *vaultRoot = self.vaultMediaRoot ?: recolo_copy_vault_media_root();
        body = recolo_read_confined_file(vaultRoot, relPath, &mime, &encoding, &errCode);
    }

    if (body == nil) {
        [task didFailWithError:[NSError errorWithDomain:@"recolo.surface" code:errCode userInfo:nil]];
        return;
    }

    NSURLResponse *response = [[NSURLResponse alloc] initWithURL:request.URL
                                                        MIMEType:mime
                                           expectedContentLength:(NSInteger)body.length
                                                textEncodingName:encoding];
    [task didReceiveResponse:response];
    [task didReceiveData:body];
    [task didFinish];
}

- (void)webView:(WKWebView *)webView stopURLSchemeTask:(id<WKURLSchemeTask>)task {
    (void)webView;
    (void)task;
}

@end

@implementation RecoloNavigation

static BOOL recolo_navigation_scheme_allowed(NSURL *url) {
    if (url == nil) {
        /* loadHTMLString can deliver a nil/empty URL for the in-memory document. */
        return YES;
    }
    NSString *scheme = url.scheme.lowercaseString ?: @"";
    if (scheme.length == 0) {
        return YES;
    }
    /* loadHTMLString uses about:blank / applewebdata: for the card document.
     * External http(s)/file/ftp navigations stay blocked. */
    return [scheme isEqualToString:@"recolo-asset"]
        || [scheme isEqualToString:@"about"]
        || [scheme isEqualToString:@"applewebdata"];
}

- (void)webView:(WKWebView *)webView
    decidePolicyForNavigationAction:(WKNavigationAction *)action
                    decisionHandler:(void (^)(WKNavigationActionPolicy))handler {
    (void)webView;
    BOOL allowed = recolo_navigation_scheme_allowed(action.request.URL);
    handler(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)webView
    decidePolicyForNavigationResponse:(WKNavigationResponse *)response
                      decisionHandler:(void (^)(WKNavigationResponsePolicy))handler {
    (void)webView;
    BOOL allowed = recolo_navigation_scheme_allowed(response.response.URL);
    handler(allowed ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}

@end

static void recolo_return_focus_to_metal(void) {
    NSWindow *win = g_window;
    if (win == nil) return;
    NSResponder *fr = win.firstResponder;
    if (g_webview != nil && [fr isKindOfClass:[NSView class]]) {
        NSView *frView = (NSView *)fr;
        if (frView == g_webview || [frView isDescendantOf:g_webview]) {
            NSView *target = g_metal_view ?: win.contentView;
            if (target != nil) {
                [win makeFirstResponder:target];
            }
        }
    }
}

@implementation RecoloKeyBridge

- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
    (void)controller;
    if (message.webView != g_webview || !message.frameInfo.isMainFrame ||
        !g_webview.acceptsCardInput || ![message.body isKindOfClass:[NSDictionary class]]) {
        return;
    }
    NSDictionary *body = message.body;
    NSString *token = body[@"key"];
    NSString *document = body[@"document"];
    if (![token isKindOfClass:[NSString class]] || ![document isKindOfClass:[NSString class]] ||
        ![document isEqualToString:@(g_document_id).stringValue]) return;
    if ([token isEqualToString:@"focus-metal"]) {
        recolo_return_focus_to_metal();
        return;
    }
    int32_t code = RECOLO_KEY_NONE;
    if ([token isEqualToString:@"space"]) code = RECOLO_KEY_SPACE;
    else if ([token isEqualToString:@"1"]) code = RECOLO_KEY_RATING_1;
    else if ([token isEqualToString:@"2"]) code = RECOLO_KEY_RATING_2;
    else if ([token isEqualToString:@"3"]) code = RECOLO_KEY_RATING_3;
    else if ([token isEqualToString:@"4"]) code = RECOLO_KEY_RATING_4;
    else if ([token isEqualToString:@"r"]) code = RECOLO_KEY_REPLAY_AUDIO;
    else if ([token isEqualToString:@"cmd+z"]) code = RECOLO_KEY_CMD_Z;
    else if ([token isEqualToString:@"cmd+k"]) code = RECOLO_KEY_CMD_K;
    else if ([token isEqualToString:@"cmd+s"]) code = RECOLO_KEY_CMD_S;
    else if ([token isEqualToString:@"cmd+1"]) code = RECOLO_KEY_CMD_1;
    else if ([token isEqualToString:@"cmd+2"]) code = RECOLO_KEY_CMD_2;
    else if ([token isEqualToString:@"cmd+3"]) code = RECOLO_KEY_CMD_3;
    else if ([token isEqualToString:@"cmd+4"]) code = RECOLO_KEY_CMD_4;
    else if ([token isEqualToString:@"cmd+5"]) code = RECOLO_KEY_CMD_5;
    else if ([token isEqualToString:@"cmd+6"]) code = RECOLO_KEY_CMD_6;
    else if ([token isEqualToString:@"cmd+n"]) code = RECOLO_KEY_CMD_N;
    else if ([token isEqualToString:@"cmd+b"]) code = RECOLO_KEY_CMD_B;
    else if ([token isEqualToString:@"cmd+i"]) code = RECOLO_KEY_CMD_I;
    else if ([token isEqualToString:@"cmd+["]) code = RECOLO_KEY_CMD_BACK;
    else if ([token isEqualToString:@"cmd+]"]) code = RECOLO_KEY_CMD_FORWARD;
    else if ([token isEqualToString:@"cmd+shift+f"]) code = RECOLO_KEY_CMD_SHIFT_F;
    else if ([token isEqualToString:@"escape"]) code = RECOLO_KEY_ESCAPE;
    else if ([token isEqualToString:@"@"]) code = RECOLO_KEY_SUSPEND;
    else if ([token isEqualToString:@"-"]) code = RECOLO_KEY_BURY;

    if (code != RECOLO_KEY_NONE) {
        recolo_key_ring_push(code);
        recolo_return_focus_to_metal();
        // WebKit can deliver this callback while Blood is waiting for an AppKit
        // event. Wake the poll once, without synthesizing a second keyboard event.
        NSEvent *wake = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                           location:NSZeroPoint modifierFlags:0 timestamp:0
                                       windowNumber:0 context:nil subtype:0 data1:0 data2:0];
        if (wake != nil) [NSApp postEvent:wake atStart:NO];
    }
}

@end

static NSString *recolo_block_external_rules_json(void) {
    /* WKContentRuleList url-filter rejects regex disjunctions (`|`). Keep one
     * rule per scheme so the offline sandbox actually compiles on macOS. */
    return
        @"[\n"
        @"  {\n"
        @"    \"trigger\": {\n"
        @"      \"url-filter\": \"^https?:\",\n"
        @"      \"resource-type\": [\"document\",\"image\",\"style-sheet\",\"script\",\"font\",\"raw\",\"svg-document\",\"media\",\"popup\"]\n"
        @"    },\n"
        @"    \"action\": { \"type\": \"block\" }\n"
        @"  },\n"
        @"  {\n"
        @"    \"trigger\": {\n"
        @"      \"url-filter\": \"^file:\",\n"
        @"      \"resource-type\": [\"document\",\"image\",\"style-sheet\",\"script\",\"font\",\"raw\",\"svg-document\",\"media\",\"popup\"]\n"
        @"    },\n"
        @"    \"action\": { \"type\": \"block\" }\n"
        @"  },\n"
        @"  {\n"
        @"    \"trigger\": {\n"
        @"      \"url-filter\": \"^wss?:\",\n"
        @"      \"resource-type\": [\"document\",\"image\",\"style-sheet\",\"script\",\"font\",\"raw\",\"svg-document\",\"media\",\"popup\"]\n"
        @"    },\n"
        @"    \"action\": { \"type\": \"block\" }\n"
        @"  },\n"
        @"  {\n"
        @"    \"trigger\": {\n"
        @"      \"url-filter\": \"^ftp:\",\n"
        @"      \"resource-type\": [\"document\",\"image\",\"style-sheet\",\"script\",\"font\",\"raw\",\"svg-document\",\"media\",\"popup\"]\n"
        @"    },\n"
        @"    \"action\": { \"type\": \"block\" }\n"
        @"  }\n"
        @"]";
}

static void recolo_install_content_rules(WKUserContentController *controller) {
    if (controller == nil) return;
    if (g_content_rule_list != nil) {
        [controller addContentRuleList:g_content_rule_list];
        return;
    }
    WKContentRuleListStore *store = [WKContentRuleListStore defaultStore];
    if (store == nil) return;
    __weak WKUserContentController *weakController = controller;
    [store compileContentRuleListForIdentifier:@"recolo.offline.block-external.v2"
                        encodedContentRuleList:recolo_block_external_rules_json()
                             completionHandler:^(WKContentRuleList *ruleList, NSError *error) {
        if (ruleList == nil) {
            NSLog(@"recolo: WKContentRuleList compile failed: %@", error.localizedDescription ?: @"unknown");
            return;
        }
        g_content_rule_list = ruleList;
        WKUserContentController *strongController = weakController;
        if (strongController != nil) {
            [strongController addContentRuleList:ruleList];
        }
    }];
}

static void recolo_discover_shell_views(NSWindow *win) {
    g_metal_view = nil;
    g_overlay_metal_view = nil;
    if (win == nil || win.contentView == nil) return;
    Class metalCls = NSClassFromString(@"UiMetalView");
    Class overlayCls = NSClassFromString(@"UiOverlayMetalView");
    for (NSView *sub in win.contentView.subviews) {
        if (metalCls != Nil && [sub isKindOfClass:metalCls]) {
            g_metal_view = sub;
        } else if (overlayCls != Nil && [sub isKindOfClass:overlayCls]) {
            g_overlay_metal_view = sub;
        }
    }
}

static void recolo_sync_z_order(void) {
    NSWindow *win = g_window;
    if (win == nil || win.contentView == nil || g_webview == nil) return;
    NSView *root = win.contentView;
    recolo_discover_shell_views(win);
    // Keep native selection and focus when the sibling order is unchanged.
    if (g_webview.superview == root) {
        NSArray<NSView *> *views = root.subviews;
        NSUInteger card = [views indexOfObjectIdenticalTo:g_webview];
        if ((!g_overlay_metal_view || card < [views indexOfObjectIdenticalTo:g_overlay_metal_view]) &&
            (!g_metal_view || card > [views indexOfObjectIdenticalTo:g_metal_view])) return;
    }
    if (g_overlay_metal_view != nil) {
        [root addSubview:g_webview positioned:NSWindowBelow relativeTo:g_overlay_metal_view];
    } else if (g_metal_view != nil) {
        [root addSubview:g_webview positioned:NSWindowAbove relativeTo:g_metal_view];
    } else if (g_webview.superview != root) {
        [root addSubview:g_webview];
    }
}

static void recolo_apply_theme_appearance(BOOL dark) {
    g_dark_mode = dark;
    if (g_webview == nil) return;
    g_webview.wantsLayer = YES;
    NSAppearanceName name = dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua;
    g_webview.appearance = [NSAppearance appearanceNamed:name];
    NSColor *bg = dark
        ? [NSColor colorWithSRGBRed:39.0/255.0 green:39.0/255.0 blue:37.0/255.0 alpha:1.0]
        : [NSColor colorWithSRGBRed:1.0 green:1.0 blue:1.0 alpha:1.0];
    if (g_webview.layer != nil) {
        g_webview.layer.backgroundColor = bg.CGColor;
    }
    if (@available(macOS 12.0, *)) {
        g_webview.underPageBackgroundColor = bg;
    }
}

static void recolo_force_surface_display(void) {
    if (g_webview == nil) return;
    [g_webview setNeedsDisplay:YES];
    if (g_webview.superview != nil) {
        [g_webview.superview setNeedsDisplay:YES];
    }
    NSWindow *win = g_window;
    if (win != nil) {
        [win displayIfNeeded];
    }
}

static void recolo_apply_visibility_and_interaction(BOOL resume) {
    if (g_webview == nil) return;
    BOOL should_show = (g_visible && !g_modal_blocked);
    BOOL was_hidden = g_webview.hidden;
    g_webview.acceptsCardInput = should_show && g_interactive;
    g_webview.hidden = !should_show;
    /* WKWebView can stay blank after hidden=YES until the document is loaded
     * again on a visible view. Reload the last card HTML when showing. */
    if (resume && was_hidden && should_show && g_last_doc != nil) {
        NSURL *base = g_last_base_url ?: [NSURL URLWithString:@"recolo-asset://bundle/"];
        [g_webview loadHTMLString:g_last_doc baseURL:base];
        recolo_force_surface_display();
    }
    if (!should_show || !g_interactive) {
        recolo_return_focus_to_metal();
    }
}

static void recolo_prepare_webview_main(void) {
    // Vault and explicitly configured resource roots are updated by their setters.
    if (g_webview != nil) return;
    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    g_assets = [RecoloAssetScheme new];
    g_assets.vaultMediaRoot = recolo_copy_vault_media_root();
    g_assets.katexRoot = recolo_resolve_katex_root();
    [configuration setURLSchemeHandler:g_assets forURLScheme:@"recolo-asset"];

    WKUserContentController *controller = configuration.userContentController;
    g_keys = [RecoloKeyBridge new];
    [controller addScriptMessageHandler:g_keys name:@"recoloKey"];

    NSString *keyScript =
        @"(function(){\n"
        @"  var dragging = false;\n"
        @"  function clearSelection(){\n"
        @"    var sel = window.getSelection ? window.getSelection() : null;\n"
        @"    if (sel && !sel.isCollapsed && sel.removeAllRanges) { sel.removeAllRanges(); }\n"
        @"  }\n"
        @"  function postKey(token){\n"
        @"    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.recoloKey) {\n"
        @"      var id = document.documentElement.getAttribute('data-card-document');\n"
        @"      if(id) window.webkit.messageHandlers.recoloKey.postMessage({key:token,document:id});\n"
        @"    }\n"
        @"  }\n"
        @"  document.addEventListener('mousedown', function(){ dragging = true; }, true);\n"
        @"  document.addEventListener('mouseup', function(){ dragging = false; }, true);\n"
        @"  window.addEventListener('blur', function(){ dragging = false; }, true);\n"
        @"  document.addEventListener('copy', function(){\n"
        @"    setTimeout(function(){ clearSelection(); postKey('focus-metal'); }, 0);\n"
        @"  }, true);\n"
        @"  document.addEventListener('keydown', function(e){\n"
        @"    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || dragging || e.ctrlKey || e.altKey) return;\n"
        @"    var t = e.target;\n"
        @"    if (t && (t.isContentEditable || (t.closest && t.closest('input,textarea,select')))) return;\n"
        @"    var k = (e.key || '').toLowerCase(), action = '';\n"
        @"    if (e.metaKey) {\n"
        @"      if (e.shiftKey && k === 'f') action = 'cmd+shift+f';\n"
        @"      else if (!e.shiftKey && (['s','k','z','b','n','i','[',']'].includes(k) || /^[1-6]$/.test(k))) action = 'cmd+' + k;\n"
        @"    } else if (k === ' ' && !e.shiftKey) {\n"
        @"      if (t && t.closest && t.closest('button,summary')) return;\n"
        @"      action = 'space';\n"
        @"    } else if (k === 'r' || k === '@' || k === '-' || /^[1-4]$/.test(k) || k === 'escape') {\n"
        @"      action = k;\n"
        @"    }\n"
        @"    if (!action) return;\n"
        @"    e.preventDefault();\n"
        @"    if (!e.repeat) { clearSelection(); postKey(action); }\n"
        @"  }, true);\n"
        @"})();\n";
    WKUserScript *userScript = [[WKUserScript alloc] initWithSource:keyScript
                                                      injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                                   forMainFrameOnly:YES];
    [controller addUserScript:userScript];
    recolo_install_content_rules(controller);

    g_navigation = [RecoloNavigation new];
    g_webview = [[RecoloCardWebView alloc] initWithFrame:NSZeroRect configuration:configuration];
    g_webview.navigationDelegate = g_navigation;
    /* P0-4: wantsLayer MUST be enabled before configuring layer properties on AppKit. */
    g_webview.wantsLayer = YES;
    g_webview.layer.cornerRadius = 12.0;
    g_webview.layer.masksToBounds = YES;
    g_webview.hidden = YES;
    recolo_apply_theme_appearance(g_dark_mode);
}

static NSWindow *recolo_resolve_nswindow(uint64_t win_handle) {
    if (win_handle == 0uLL) return nil;
    void *ptr = blood_mac_nswindow(win_handle);
    if (ptr == NULL) {
        return nil;
    }
    id obj = (__bridge id)ptr;
    return [obj isKindOfClass:[NSWindow class]] ? (NSWindow *)obj : nil;
}

/* The shell uses a transparent, full-size titlebar. Its three window buttons
 * live outside the content view. Convert through the common window rather
 * than treating screen positions or backing pixels as points. The independent
 * study list has its own titlebar and may sit on another display. */
uint32_t recolo_mac_surface_controls_leading(uint64_t win_handle) {
    if (win_handle == 0 || NSApp == nil) return 0;
    __block uint32_t inset = 0;
    recolo_on_main_sync(^{
        @autoreleasepool {
            NSWindow *window = recolo_resolve_nswindow(win_handle);
            NSView *content = window.contentView;
            if (!content) return;
            const NSWindowButton controls[] = {
                NSWindowCloseButton, NSWindowMiniaturizeButton, NSWindowZoomButton
            };
            for (size_t i = 0; i < sizeof controls / sizeof controls[0]; ++i) {
                NSButton *button = [window standardWindowButton:controls[i]];
                if (button.window != window || button.isHiddenOrHasHiddenAncestor) continue;
                NSRect rect = [button convertRect:button.bounds toView:content];
                CGFloat x = NSMaxX(rect) - NSMinX(content.bounds);
                if (!NSIsEmptyRect(rect) && isfinite(x) && x > 0 && x <= NSWidth(content.bounds)) {
                    inset = MAX(inset, (uint32_t)ceil(x + 8.0));
                }
            }
        }
    });
    return inset;
}

int32_t recolo_mac_surface_set_vault_root(const char *path_utf8) {
    if (path_utf8 == NULL || path_utf8[0] == '\0') {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    NSString *rootStr = [NSString stringWithUTF8String:path_utf8];
    if (rootStr == nil || rootStr.length == 0) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    NSURL *rootUrl = [[NSURL fileURLWithPath:rootStr isDirectory:YES] URLByResolvingSymlinksInPath];
    NSURL *mediaUrl = [rootUrl URLByAppendingPathComponent:@"media" isDirectory:YES];
    NSURL *resolvedRoot = mediaUrl.URLByResolvingSymlinksInPath;
    if (resolvedRoot == nil || resolvedRoot.path.length == 0) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }

    os_unfair_lock_lock(&g_surface_lock);
    g_vault_media_root = resolvedRoot;
    BOOL has_webview = (g_webview != nil);
    os_unfair_lock_unlock(&g_surface_lock);

    if (has_webview && NSApp != nil) {
        recolo_on_main_sync(^{
            if (g_assets != nil) {
                if (![g_assets.vaultMediaRoot isEqual:resolvedRoot]) {
                    g_next_face = nil;
                    g_last_doc = nil;
                    g_last_base_url = nil;
                    ++g_document_id;
                    recolo_key_ring_clear();
                }
                g_assets.vaultMediaRoot = resolvedRoot;
            }
        });
    }
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_set_katex_root(const char *path_utf8) {
    if (path_utf8 == NULL || path_utf8[0] == '\0') {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    NSString *rootStr = [NSString stringWithUTF8String:path_utf8];
    if (rootStr == nil || rootStr.length == 0) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    NSURL *resolvedRoot = [[NSURL fileURLWithPath:rootStr isDirectory:YES] URLByStandardizingPath].URLByResolvingSymlinksInPath;
    if (resolvedRoot == nil || resolvedRoot.path.length == 0) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }

    os_unfair_lock_lock(&g_surface_lock);
    g_katex_root = resolvedRoot;
    BOOL has_webview = (g_webview != nil);
    os_unfair_lock_unlock(&g_surface_lock);

    if (has_webview && NSApp != nil) {
        recolo_on_main_sync(^{
            if (g_assets != nil) {
                g_assets.katexRoot = recolo_complete_katex(resolvedRoot);
            }
        });
    }
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_attach(uint64_t win_handle, uint32_t slot_id) {
    if (win_handle == 0uLL) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    NSWindow *resolved = recolo_resolve_nswindow(win_handle);
    os_unfair_lock_lock(&g_surface_lock);
    g_host_handle = win_handle;
    g_slot = slot_id;
    g_window = resolved;
    os_unfair_lock_unlock(&g_surface_lock);

    if (resolved != nil && NSApp != nil) {
        recolo_on_main_sync(^{
            recolo_prepare_webview_main();
            recolo_sync_z_order();
        });
    }
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_sync_placement(
    uint32_t slot_id,
    float x,
    float y,
    float width,
    float height,
    float corner_radius,
    uint8_t visible,
    uint8_t interactive
) {
    if (!isfinite(x) || !isfinite(y) || !isfinite(width) || !isfinite(height) || !isfinite(corner_radius)) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    if (width < 0.0f || height < 0.0f) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    os_unfair_lock_lock(&g_surface_lock);
    if (g_host_handle == 0uLL || slot_id != g_slot) {
        os_unfair_lock_unlock(&g_surface_lock);
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    g_visible = (visible != 0u);
    g_interactive = (interactive != 0u);
    BOOL has_gui = (g_webview != nil && NSApp != nil);
    os_unfair_lock_unlock(&g_surface_lock);

    if (!has_gui) {
        return RECOLO_PLAT_OK;
    }

    recolo_on_main_sync(^{
        if (g_webview == nil) {
            return;
        }
        recolo_sync_z_order();

        CGFloat fy = (CGFloat)y;
        NSWindow *win = g_window;
        if (win != nil && win.contentView != nil && !win.contentView.isFlipped) {
            CGFloat ch = win.contentView.bounds.size.height;
            fy = ch - (CGFloat)y - (CGFloat)height;
        }

        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        g_webview.wantsLayer = YES;
        g_webview.frame = NSMakeRect((CGFloat)x, fy, (CGFloat)width, (CGFloat)height);
        if (g_webview.layer != nil) {
            g_webview.layer.cornerRadius = (CGFloat)(corner_radius > 0.0f ? corner_radius : 0.0f);
            g_webview.layer.masksToBounds = YES;
        }
        recolo_apply_visibility_and_interaction(YES);
        [CATransaction commit];
    });
    return RECOLO_PLAT_OK;
}

void recolo_mac_surface_prepare(uint64_t revision, const uint8_t *body, size_t n) {
    if (NSApp == nil) return;
    NSString *expected = (body && n > 0 && n <= 131072)
        ? [[NSString alloc] initWithBytes:body length:n encoding:NSUTF8StringEncoding] : nil;
    recolo_on_main_sync(^{
        if (revision == g_doc_rev) g_next_face = expected;
    });
}

int32_t recolo_mac_surface_render_document(
    uint64_t doc_rev,
    const uint8_t *html_ptr,
    size_t html_len,
    uint8_t dark_mode
) {
    if (html_ptr == NULL && html_len > 0u) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    NSData *raw = (html_len > 0u) ? [NSData dataWithBytes:html_ptr length:html_len] : [NSData data];
    NSString *bodyHtml = [[NSString alloc] initWithData:raw encoding:NSUTF8StringEncoding] ?: @"";
    BOOL dark = (dark_mode != 0u);

    os_unfair_lock_lock(&g_surface_lock);
    BOOL consecutive = (g_doc_rev != 0 && doc_rev == g_doc_rev + 1 && g_dark_mode == dark);
    g_doc_rev = (doc_rev == 0uLL) ? (g_doc_rev + 1uLL) : doc_rev;
    g_dark_mode = dark;
    BOOL has_gui = ((g_webview != nil || g_window != nil) && NSApp != nil);
    os_unfair_lock_unlock(&g_surface_lock);

    if (!has_gui) {
        return RECOLO_PLAT_OK;
    }

    recolo_on_main_sync(^{
        recolo_prepare_webview_main();
        BOOL flip = consecutive && [g_next_face isEqualToString:bodyHtml] &&
                    !g_webview.hidden && !g_webview.loading && g_webview.acceptsCardInput;
        g_next_face = nil;
        recolo_apply_theme_appearance(dark);
        NSString *themeAttr = dark ? @"dark" : @"light";
        NSString *previous = @(g_document_id).stringValue;
        uint64_t identity = ++g_document_id;
        NSString *doc = [NSString stringWithFormat:
            @"<!DOCTYPE html>"
            @"<html lang='%@' data-motion='%@' data-theme='%@' data-card-document='%@'>"
            @"<head>"
            @"<meta charset='utf-8'>"
            @"<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline' recolo-asset:; script-src recolo-asset://bundle recolo-asset://katex; img-src recolo-asset:; media-src recolo-asset:; font-src recolo-asset:; connect-src 'none'; frame-src 'none'; object-src 'none';\">"
            @"<link rel='stylesheet' href='recolo-asset://katex/katex.min.css'>"
            @"<link rel='stylesheet' href='recolo-asset://bundle/recolo.css'>"
            @"<script src='recolo-asset://katex/katex.min.js' defer></script>"
            @"<script src='recolo-asset://bundle/math-cloze.js' defer></script>"
            @"</head>"
            @"<body><main class='recolo-card'>%@</main></body>"
            @"</html>",
            g_chinese ? @"zh-Hans" : @"en",
            g_reduced_motion ? @"reduced" : @"full",
            themeAttr,
            @(identity).stringValue,
            bodyHtml
        ];
        NSURL *base = [NSURL URLWithString:@"recolo-asset://bundle/"];
        g_last_doc = [doc copy];
        g_last_base_url = base;
        /* On restore, keep a complete offline document even after a fast flip. */
        recolo_apply_visibility_and_interaction(NO);
        if (flip) {
            NSDictionary *args = @{@"previous": previous, @"identity": @(identity).stringValue,
                                   @"markup": bodyHtml};
            __weak RecoloCardWebView *view = g_webview;
            [g_webview callAsyncJavaScript:recolo_flip_script() arguments:args inFrame:nil
                            inContentWorld:WKContentWorld.pageWorld
                         completionHandler:^(id result, NSError *error) {
                if (!g_webview || view != g_webview || identity != g_document_id) return;
                if (error || ![result isEqual:@YES]) {
                    [g_webview loadHTMLString:g_last_doc baseURL:g_last_base_url];
                }
                recolo_force_surface_display();
            }];
            return;
        }
        [g_webview loadHTMLString:doc baseURL:base];
        recolo_force_surface_display();
    });
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_set_modal_blocked(uint8_t blocked) {
    os_unfair_lock_lock(&g_surface_lock);
    g_modal_blocked = (blocked != 0u);
    BOOL has_gui = (g_webview != nil && NSApp != nil);
    os_unfair_lock_unlock(&g_surface_lock);

    if (!has_gui) {
        return RECOLO_PLAT_OK;
    }

    recolo_on_main_sync(^{
        if (g_modal_blocked) {
            recolo_return_focus_to_metal();
        }
        recolo_apply_visibility_and_interaction(YES);
    });
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_is_visible(void) {
    os_unfair_lock_lock(&g_surface_lock);
    int32_t vis = (g_visible && !g_modal_blocked) ? 1 : 0;
    os_unfair_lock_unlock(&g_surface_lock);
    return vis;
}

int32_t recolo_mac_surface_poll_key(void) {
    return recolo_key_ring_pop();
}

int32_t recolo_mac_surface_inject_key(int32_t key_code) {
    if (key_code <= RECOLO_KEY_NONE || key_code > RECOLO_KEY_LAST) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    recolo_key_ring_push(key_code);
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_capture_snapshot(uint32_t external_slot) {
    os_unfair_lock_lock(&g_surface_lock);
    uint64_t host = g_host_handle;
    BOOL has_gui = (g_webview != nil && NSApp != nil);
    os_unfair_lock_unlock(&g_surface_lock);

    if (host == 0uLL) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    if (!has_gui) {
        return RECOLO_PLAT_OK;
    }

    __block int32_t status = RECOLO_PLAT_OK;
    recolo_on_main_sync(^{
        if (g_webview == nil || g_host_handle == 0uLL) {
            status = RECOLO_PLAT_ERR_INVALID_ARG;
            return;
        }
        WKSnapshotConfiguration *cfg = [WKSnapshotConfiguration new];
        cfg.rect = g_webview.bounds;
        [g_webview takeSnapshotWithConfiguration:cfg completionHandler:^(NSImage *snapshotImage, NSError *error) {
            if (error != nil || snapshotImage == nil) {
                return;
            }
            CGImageRef cgImg = [snapshotImage CGImageForProposedRect:NULL context:nil hints:nil];
            if (cgImg == NULL) return;
            size_t w = CGImageGetWidth(cgImg);
            size_t h = CGImageGetHeight(cgImg);
            if (w == 0u || h == 0u) return;

            CVPixelBufferRef px = NULL;
            NSDictionary *attrs = @{
                (__bridge id)kCVPixelBufferCGImageCompatibilityKey: @YES,
                (__bridge id)kCVPixelBufferCGBitmapContextCompatibilityKey: @YES,
                (__bridge id)kCVPixelBufferMetalCompatibilityKey: @YES,
            };
            if (CVPixelBufferCreate(kCFAllocatorDefault, w, h, kCVPixelFormatType_32BGRA,
                                    (__bridge CFDictionaryRef)attrs, &px) != kCVReturnSuccess || px == NULL) {
                return;
            }
            CVPixelBufferLockBaseAddress(px, 0);
            void *base = CVPixelBufferGetBaseAddress(px);
            size_t bpr = CVPixelBufferGetBytesPerRow(px);
            CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
            CGContextRef ctx = CGBitmapContextCreate(
                base, w, h, 8, bpr, cs,
                (CGBitmapInfo)kCGBitmapByteOrder32Little | (CGBitmapInfo)kCGImageAlphaPremultipliedFirst
            );
            if (ctx != NULL) {
                CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h), cgImg);
                CGContextRelease(ctx);
            }
            CGColorSpaceRelease(cs);
            CVPixelBufferUnlockBaseAddress(px, 0);

            if (external_slot > 0u) {
                /* kind = 2 (CVPixelBufferRef), flags = 1 (UI_EXT_PREMULTIPLIED) */
                (void)blood_mac_set_external_texture(host, (uint64_t)external_slot, 2uLL, (uint64_t)(uintptr_t)px, 1uLL);
            }
            CVPixelBufferRelease(px);
        }];
    });
    return status;
}

void recolo_mac_surface_dispose(void) {
    os_unfair_lock_lock(&g_surface_lock);
    BOOL has_gui = (g_webview != nil && NSApp != nil);
    g_window = nil;
    g_metal_view = nil;
    g_overlay_metal_view = nil;
    g_host_handle = 0uLL;
    g_slot = 0u;
    g_doc_rev = 0uLL;
    g_visible = NO;
    g_interactive = NO;
    g_modal_blocked = NO;
    os_unfair_lock_unlock(&g_surface_lock);
    recolo_key_ring_clear();

    if (has_gui) {
        recolo_on_main_sync(^{
            if (g_webview != nil) {
                WKUserContentController *controller = g_webview.configuration.userContentController;
                [controller removeScriptMessageHandlerForName:@"recoloKey"];
                [controller removeAllUserScripts];
                [controller removeAllContentRuleLists];
                g_webview.navigationDelegate = nil;
                [g_webview stopLoading];
                [g_webview removeFromSuperview];
                g_last_doc = nil;
                g_last_base_url = nil;
                g_next_face = nil;
            }
            g_webview = nil;
            g_assets = nil;
            g_navigation = nil;
            g_keys = nil;
        });
    }
}
