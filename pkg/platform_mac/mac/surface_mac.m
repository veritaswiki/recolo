/* Native offline CardSurface host. The C ABI deliberately carries POD values only. */
#include "../platform_abi.h"
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <QuartzCore/QuartzCore.h>
#import <WebKit/WebKit.h>

#if !__has_feature(objc_arc)
#error "surface_mac.m requires ARC"
#endif

@interface RecoloAssetScheme : NSObject <WKURLSchemeHandler>
@property(nonatomic, strong) NSURL *vaultMediaRoot;
@end

@interface RecoloNavigation : NSObject <WKNavigationDelegate>
@end

@interface RecoloKeyBridge : NSObject <WKScriptMessageHandler>
@end

static NSWindow *g_window;
static WKWebView *g_webview;
static uint32_t g_slot;
static uint64_t g_doc_rev;
static BOOL g_modal_blocked;
static RecoloAssetScheme *g_assets;
static RecoloNavigation *g_navigation;
static RecoloKeyBridge *g_keys;

static BOOL recolo_safe_relative_path(NSString *path) {
    if (path.length == 0 || [path hasPrefix:@"/"] || [path containsString:@"\\"] || [path containsString:@"\0"]) return NO;
    for (NSString *part in [path componentsSeparatedByString:@"/"]) {
        if (part.length == 0 || [part isEqualToString:@"."] || [part isEqualToString:@".."]) return NO;
    }
    return YES;
}

@implementation RecoloAssetScheme
- (void)webView:(WKWebView *)webView startURLSchemeTask:(id<WKURLSchemeTask>)task {
    NSURLRequest *request = task.request;
    NSString *path = request.URL.path ?: @"";
    if (![request.URL.host isEqualToString:@"bundle"] && ![request.URL.host isEqualToString:@"media"]) {
        [task didFailWithError:[NSError errorWithDomain:@"recolo.surface" code:2 userInfo:nil]];
        return;
    }
    if (![request.URL.host isEqualToString:@"bundle"] && !recolo_safe_relative_path(path)) {
        [task didFailWithError:[NSError errorWithDomain:@"recolo.surface" code:3 userInfo:nil]];
        return;
    }
    NSData *body = nil;
    NSString *mime = @"text/plain";
    if ([request.URL.host isEqualToString:@"bundle"]) {
        NSString *css = @":root{color-scheme:light dark}body{font: -apple-system-body;margin:0;padding:24px;background:transparent;color:Canvas}code{font-family:ui-monospace} .cloze{border-bottom:1px solid currentColor;padding:0 3px}";
        body = [css dataUsingEncoding:NSUTF8StringEncoding]; mime = @"text/css";
    } else if (self.vaultMediaRoot != nil) {
        NSURL *candidate = [self.vaultMediaRoot URLByAppendingPathComponent:path];
        NSURL *resolved = candidate.URLByResolvingSymlinksInPath;
        NSString *root = self.vaultMediaRoot.URLByResolvingSymlinksInPath.path ?: @"";
        if (![resolved.path hasPrefix:[root stringByAppendingString:@"/"]]) {
            [task didFailWithError:[NSError errorWithDomain:@"recolo.surface" code:4 userInfo:nil]]; return;
        }
        body = [NSData dataWithContentsOfURL:resolved];
        mime = @"application/octet-stream";
    }
    if (body == nil) { [task didFailWithError:[NSError errorWithDomain:@"recolo.surface" code:5 userInfo:nil]]; return; }
    NSURLResponse *response = [[NSURLResponse alloc] initWithURL:request.URL MIMEType:mime expectedContentLength:(NSInteger)body.length textEncodingName:@"utf-8"];
    [task didReceiveResponse:response]; [task didReceiveData:body]; [task didFinish];
}
- (void)webView:(WKWebView *)webView stopURLSchemeTask:(id<WKURLSchemeTask>)task { }
@end

@implementation RecoloNavigation
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))handler {
    NSString *scheme = action.request.URL.scheme.lowercaseString ?: @"";
    handler([scheme isEqualToString:@"recolo-asset"] ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)response decisionHandler:(void (^)(WKNavigationResponsePolicy))handler {
    NSString *scheme = response.response.URL.scheme.lowercaseString ?: @"";
    handler([scheme isEqualToString:@"recolo-asset"] ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}
@end

@implementation RecoloKeyBridge
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message { (void)controller; (void)message; }
@end

static void recolo_prepare_webview(void) {
    if (g_webview != nil) return;
    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    g_assets = [RecoloAssetScheme new];
    [configuration setURLSchemeHandler:g_assets forURLScheme:@"recolo-asset"];
    WKUserContentController *controller = configuration.userContentController;
    g_keys = [RecoloKeyBridge new];
    [controller addScriptMessageHandler:g_keys name:@"recoloKey"];
    NSString *script = @"document.addEventListener('keydown',function(e){if(e.metaKey&&['k','z'].includes(e.key.toLowerCase())||[' ','1','2','3','4','r','R'].includes(e.key)){window.webkit.messageHandlers.recoloKey.postMessage(e.key);}});";
    [controller addUserScript:[[WKUserScript alloc] initWithSource:script injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
    g_navigation = [RecoloNavigation new];
    g_webview = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:configuration];
    g_webview.navigationDelegate = g_navigation;
    g_webview.drawsBackground = NO;
    g_webview.hidden = YES;
    g_webview.layer.cornerRadius = 12.0;
    g_webview.layer.masksToBounds = YES;
}

int32_t recolo_mac_surface_attach(uint64_t win_handle, uint32_t slot_id) {
    if (win_handle == 0) return RECOLO_PLAT_ERR_INVALID_ARG;
    recolo_prepare_webview();
    g_window = (__bridge NSWindow *)(void *)(uintptr_t)win_handle; g_slot = slot_id;
    if (g_window.contentView != nil && g_webview.superview != g_window.contentView) [g_window.contentView addSubview:g_webview positioned:NSWindowBelow relativeTo:nil];
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_sync_placement(uint32_t slot_id, float x, float y, float width, float height, float corner_radius, uint8_t visible, uint8_t interactive) {
    if (g_window == nil || slot_id != g_slot || width < 0 || height < 0) return RECOLO_PLAT_ERR_INVALID_ARG;
    [CATransaction begin]; [CATransaction setDisableActions:YES];
    g_webview.frame = NSMakeRect(x, y, width, height); g_webview.layer.cornerRadius = MAX(0, corner_radius);
    (void)interactive; g_webview.hidden = visible == 0 || g_modal_blocked;
    [CATransaction commit]; return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_render_document(uint64_t doc_rev, const uint8_t *html_ptr, size_t html_len, uint8_t dark_mode) {
    if (html_ptr == NULL && html_len > 0) return RECOLO_PLAT_ERR_INVALID_ARG;
    recolo_prepare_webview(); g_doc_rev = doc_rev;
    NSString *html = [[NSString alloc] initWithBytes:html_ptr length:html_len encoding:NSUTF8StringEncoding] ?: @"";
    NSString *theme = dark_mode ? @"<style>:root{color-scheme:dark}</style>" : @"<style>:root{color-scheme:light}</style>";
    [g_webview loadHTMLString:[theme stringByAppendingString:html] baseURL:[NSURL URLWithString:@"recolo-asset://bundle/"]];
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_set_modal_blocked(uint8_t blocked) { g_modal_blocked = blocked != 0; if (g_webview != nil) g_webview.hidden = g_modal_blocked; return RECOLO_PLAT_OK; }
void recolo_mac_surface_dispose(void) { [g_webview.configuration.userContentController removeScriptMessageHandlerForName:@"recoloKey"]; [g_webview stopLoading]; [g_webview removeFromSuperview]; g_webview = nil; g_assets = nil; g_navigation = nil; g_keys = nil; g_window = nil; g_slot = 0; g_doc_rev = 0; g_modal_blocked = NO; }
