/* Native integration fixture for the public Recolo surface ABI. No vault,
 * Accessibility access, recording permission or global keyboard events. */
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../../pkg/platform_mac/platform_abi.h"

#define REQUIRE(cond) do { \
    if (!(cond)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #cond); exit(1); } \
} while (0)

static NSWindow *fixture;
static WKWebView *web;

/* Override the platform package's weak fallback, as the Blood shell does. */
void *blood_mac_nswindow(uint64_t handle) {
    return handle == 77 ? (__bridge void *)fixture : NULL;
}

@interface UiMetalView : NSView
@end
@implementation UiMetalView
- (BOOL)acceptsFirstResponder { return YES; }
@end

static void pump(void) {
    @autoreleasepool {
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.015]];
    }
}

static id evaluate(NSString *script) {
    __block BOOL finished = NO;
    __block id answer = nil;
    __block NSError *failure = nil;
    [web evaluateJavaScript:script completionHandler:^(id value, NSError *error) {
        answer = value;
        failure = error;
        finished = YES;
    }];
    NSDate *until = [NSDate dateWithTimeIntervalSinceNow:8];
    while (!finished && until.timeIntervalSinceNow > 0) pump();
    if (failure) fprintf(stderr, "WebKit error %ld\n", (long)failure.code);
    REQUIRE(finished && !failure);
    return answer;
}

static void ready(NSString *check) {
    NSDate *until = [NSDate dateWithTimeIntervalSinceNow:12];
    do {
        pump();
        if (!web.loading && [evaluate(check) isEqual:@YES]) return;
    } while (until.timeIntervalSinceNow > 0);
    fprintf(stderr, "FAIL WebKit timed out waiting for %s\n", check.UTF8String);
    exit(1);
}

static int32_t next_key(void) {
    NSDate *until = [NSDate dateWithTimeIntervalSinceNow:4];
    int32_t code;
    while ((code = recolo_mac_surface_poll_key()) == RECOLO_KEY_NONE && until.timeIntervalSinceNow > 0) pump();
    return code;
}

static void geometry(void) {
    fixture = [[NSWindow alloc] initWithContentRect:NSMakeRect(80, 90, 520, 440)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable |
                  NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView
        backing:NSBackingStoreBuffered defer:NO];
    fixture.releasedWhenClosed = NO;
    fixture.titlebarAppearsTransparent = YES;
    fixture.titleVisibility = NSWindowTitleHidden;
    fixture.title = @"Recolo QA · synthetic card";
    [fixture.contentView addSubview:[[UiMetalView alloc] initWithFrame:fixture.contentView.bounds]];
    [fixture makeKeyAndOrderFront:nil];
    pump();
    REQUIRE(recolo_mac_surface_controls_leading(0) == 0);
    uint32_t space = recolo_mac_surface_controls_leading(77);
    REQUIRE(space > 0 && space < 520);
    const NSWindowButton ids[] = {NSWindowCloseButton, NSWindowMiniaturizeButton, NSWindowZoomButton};
    for (size_t i = 0; i < 3; i++) {
        NSButton *button = [fixture standardWindowButton:ids[i]];
        REQUIRE(button && !button.isHiddenOrHasHiddenAncestor);
        NSRect frame = [fixture.contentView convertRect:button.frame fromView:button.superview];
        REQUIRE(NSMaxX(frame) + 8 <= space);
    }
    printf("PASS native 520x440 window, control clearance %u pt\n", space);
}

static void place(bool interactive) {
    REQUIRE(recolo_mac_surface_sync_placement(0, 16, 88, 488, 180, 12, 1, interactive) == 0);
}

static void keys(void) {
    evaluate(@"(()=>{ const send = (key, flags={}) => document.dispatchEvent(new KeyboardEvent('keydown',{key,...flags}));"
              "send('3',{isComposing:true});send(' ');"
              "for(let i=0;i<18;i++)send(' ',{repeat:true});"
              "send('z',{metaKey:true});for(let i=0;i<18;i++)send('z',{metaKey:true,repeat:true});"
              "window.webkit.messageHandlers.recoloKey.postMessage({key:'3',document:'stale'});"
              "send('i',{metaKey:true});send('F',{metaKey:true,shiftKey:true});send('Escape');return true})()");
    REQUIRE(next_key() == RECOLO_KEY_SPACE);
    REQUIRE(next_key() == RECOLO_KEY_CMD_Z);
    REQUIRE(next_key() == RECOLO_KEY_CMD_I);
    REQUIRE(next_key() == RECOLO_KEY_CMD_SHIFT_F);
    REQUIRE(next_key() == RECOLO_KEY_ESCAPE);
    REQUIRE(recolo_mac_surface_poll_key() == RECOLO_KEY_NONE);
    place(false);
    REQUIRE(!web.acceptsFirstResponder);
    REQUIRE([web hitTest:NSMakePoint(28, NSMidY(web.frame))] == nil);
    place(true);
    puts("PASS hosted repeat, synthetic composition, stale message and native focus barrier");
}

static void cards(void) {
    const char *front = "<p id='question'>月球的逃逸速度是多少？</p>";
    const char *back = "<div class='recolo-math-display' data-latex='x^2'>x^2</div>";
    NSString *has_answer = @"!!document.querySelector('main .katex')";
    recolo_mac_surface_preferences(1, 1);
    REQUIRE(recolo_mac_surface_attach(77, 0) == 0);
    place(true);
    for (NSView *sub in fixture.contentView.subviews) {
        if ([sub isKindOfClass:WKWebView.class]) web = (WKWebView *)sub;
    }
    REQUIRE(web && !web.hidden && fabs(NSWidth(web.frame) - 488) < 0.1);
    REQUIRE(recolo_mac_surface_render_document(1, (const uint8_t *)front, strlen(front), 1) == 0);
    ready(@"!!document.querySelector('#question') && typeof window.recoloTypeset === 'function'");
    REQUIRE([evaluate(@"document.documentElement.lang") isEqual:@"zh-Hans"]);
    REQUIRE([evaluate(@"document.documentElement.dataset.motion") isEqual:@"reduced"]);
    REQUIRE([evaluate(@"getComputedStyle(document.body).backgroundColor") isEqual:@"rgb(39, 39, 37)"]);
    keys();
    evaluate(@"window.__fixtureMarker = 1;true");
    for (uint64_t i = 1; i <= 20; i++) {
        const char *side = i % 2 ? back : front;
        recolo_mac_surface_prepare(i, (const uint8_t *)side, strlen(side));
        REQUIRE(recolo_mac_surface_render_document(i+1, (const uint8_t *)side, strlen(side), 1) == 0);
        ready(i % 2 ? has_answer : @"!!document.querySelector('#question') && !document.querySelector('.katex')");
        REQUIRE([evaluate(@"window.__fixtureMarker === 1") isEqual:@YES]);
    }
    REQUIRE(recolo_mac_surface_set_modal_blocked(1) == 0 && web.hidden);
    REQUIRE(recolo_mac_surface_set_modal_blocked(0) == 0 && !web.hidden);
    ready(@"!!document.querySelector('#question')");
    recolo_mac_surface_preferences(0, 0);
    REQUIRE(recolo_mac_surface_render_document(22, (const uint8_t *)back, strlen(back), 0) == 0);
    ready(@"document.documentElement.lang === 'en' && !!document.querySelector('.katex')");
    REQUIRE([evaluate(@"getComputedStyle(document.body).backgroundColor") isEqual:@"rgb(255, 255, 255)"]);
    puts("PASS staged KaTeX, 20 in-place flips, modal, language, motion and both themes");
    recolo_mac_surface_dispose();
    REQUIRE(web.superview == nil);
}

int main(void) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [app finishLaunching];
        REQUIRE(recolo_mac_surface_desktop_init(1) == 2);
        geometry();
        cards();
        [fixture close];
        puts("Diagnostic only. No hardware sign-off.");
    }
    return 0;
}
