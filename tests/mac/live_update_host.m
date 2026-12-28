/* Disposable macOS CI host only. Exercise the same Recolo menu, actual
 * Sparkle controls and production feed. Neither this executable nor the
 * simulated prior version is ever placed in a release. */
#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../../pkg/platform_mac/platform_abi.h"

uint8_t recolo_mac_surface_chinese(void) { return 1; }

static NSButton *find_button(NSView *view, NSString *selector) {
    if (!view || view.hiddenOrHasHiddenAncestor) return nil;
    if ([view isKindOfClass:NSButton.class]) {
        NSButton *button = (NSButton *)view;
        if (button.isEnabled && button.action &&
            [NSStringFromSelector(button.action) isEqualToString:selector]) return button;
    }
    for (NSView *child in view.subviews) {
        NSButton *button = find_button(child, selector);
        if (button) return button;
    }
    return nil;
}

static void diagnostics(NSView *view) {
    if ([view isKindOfClass:NSButton.class]) {
        NSButton *button = (NSButton *)view;
        fprintf(stderr, "Button %s (%s) enabled=%d\n", button.title.UTF8String,
                button.action ? sel_getName(button.action) : "-", button.enabled);
    } else if ([view isKindOfClass:NSTextField.class]) {
        NSString *value = [(NSTextField *)view stringValue];
        if (value.length) fprintf(stderr, "Text %.280s\n", value.UTF8String);
    }
    for (NSView *child in view.subviews) diagnostics(child);
}

static void test_live_update(void) {
    NSMenu *bar = [[NSMenu alloc] initWithTitle:@"Recolo"];
    NSMenu *app = [[NSMenu alloc] initWithTitle:@"Recolo"];
    NSMenuItem *root = [bar addItemWithTitle:@"Recolo" action:NULL keyEquivalent:@""];
    root.submenu = app;
    NSApp.mainMenu = bar;
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(120, 300, 640, 440)
        styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    window.title = @"Recolo disposable upgrade fixture";
    [window makeKeyAndOrderFront:nil];
    [NSApp activate];
    uint32_t status = recolo_mac_surface_updater(RECOLO_UPDATE_POLL, 0);
    if (status != RECOLO_UPDATER_MANUAL && status != RECOLO_UPDATER_DAILY) {
        fprintf(stderr, "Cannot start update host (%u)\n", status);
        exit(1);
    }
    NSMenuItem *item = [app itemAtIndex:0];
    if (![item.title isEqualToString:@"检查更新…"]) exit(2);
    __block unsigned stage = 0;
    NSDate *start = [NSDate date];
    NSTimer *timer = [NSTimer timerWithTimeInterval:0.25 repeats:YES block:^(NSTimer *t) {
        (void)t;
        if (-[start timeIntervalSinceNow] >= 130) {
            fprintf(stderr, "Timed out during update stage %u\n", stage);
            for (NSWindow *w in NSApp.windows) {
                if (w.isVisible && w != window) {
                    fprintf(stderr, "Window %.120s\n", w.title.UTF8String);
                    diagnostics(w.contentView);
                }
            }
            exit(3);
        }
        if (stage == 0) {
            [app update];
            if (item.isEnabled && -[start timeIntervalSinceNow] > 1) {
                stage = 1;
                puts("STEP 1 Recolo > Check for Updates");
                [app performActionForItemAtIndex:0];
            }
            return;
        }
        if (stage > 2) return;
        NSString *action = stage == 1 ? @"installUpdate:" : @"installAndRestart:";
        for (NSWindow *w in NSApp.windows) {
            if (!w.isVisible || w == window) continue;
            NSButton *button = find_button(w.contentView, action);
            if (button) {
                fprintf(stdout, "STEP %u Sparkle %s (%s)\n", ++stage, button.title.UTF8String, action.UTF8String);
                [button performClick:nil];
                return;
            }
        }
    }];
    [[NSRunLoop mainRunLoop] addTimer:timer forMode:NSRunLoopCommonModes];
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        setbuf(stdout, NULL);
        if (!getenv("GITHUB_ACTIONS") || !getenv("RUNNER_ENVIRONMENT") ||
            strcmp(getenv("RUNNER_ENVIRONMENT"), "github-hosted") != 0) return 64;
        if (argc == 3 && strcmp(argv[1], "running") == 0) {
            NSString *appPath = [NSString stringWithUTF8String:argv[2]];
            for (NSRunningApplication *running in NSWorkspace.sharedWorkspace.runningApplications) {
                if ([running.bundleIdentifier isEqualToString:@"org.veritaswiki.recolo"] &&
                    [running.bundleURL.path.stringByResolvingSymlinksInPath
                     isEqualToString:appPath.stringByResolvingSymlinksInPath] && !running.terminated &&
                    running.finishedLaunching) {
                    printf("Relaunched Recolo process %d at expected path\n", running.processIdentifier);
                    return 0;
                }
            }
            return 1;
        }
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        dispatch_async(dispatch_get_main_queue(), ^{ test_live_update(); });
        [NSApp run];
    }
    return 0;
}
