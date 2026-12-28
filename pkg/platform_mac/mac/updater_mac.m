/* Only an installed Recolo.app starts Sparkle. Keep loose binaries, card
 * rendering, tests, and every headless command independent of the framework. */
#include "../platform_abi.h"
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#include <string.h>

/* Sparkle 2's public interfaces, loaded from the signed app bundle at runtime.
 * The package test compiles this bridge against the real framework on macOS. */
@protocol RCUpdater <NSObject>
@property (nonatomic) BOOL automaticallyChecksForUpdates;
@property (nonatomic, readonly) BOOL canCheckForUpdates;
- (BOOL)startUpdater:(NSError **)error;
- (void)checkForUpdates;
@end

@protocol RCController <NSObject>
- (instancetype)initWithStartingUpdater:(BOOL)start
                        updaterDelegate:(id)delegate
                     userDriverDelegate:(id)userDelegate;
@property (nonatomic, readonly) id<RCUpdater> updater;
@end

@interface RCSoftwareUpdates : NSObject <NSMenuItemValidation>
@property (nonatomic, strong) id<RCController> controller;
@property (nonatomic, strong) NSMenuItem *menuItem;
@property (nonatomic, copy) void (^pendingRestart)(void);
@property (nonatomic) BOOL blocked;
@property (nonatomic) uint32_t status;
@end

static NSString *rc_localized(NSString *zh, NSString *en) {
    return recolo_mac_surface_chinese() ? zh : en;
}

static BOOL rc_read_only(NSURL *appURL) {
    NSNumber *readOnly = nil;
    [appURL getResourceValue:&readOnly forKey:NSURLVolumeIsReadOnlyKey error:nil];
    return readOnly.boolValue || [appURL.pathComponents containsObject:@"AppTranslocation"];
}

@implementation RCSoftwareUpdates

- (instancetype)init {
    self = [super init];
    if (!self) return nil;
    NSBundle *app = NSBundle.mainBundle;
    if (![app.bundleURL.pathExtension isEqualToString:@"app"] ||
        ![app objectForInfoDictionaryKey:@"SUFeedURL"]) return self;
    if (rc_read_only(app.bundleURL)) {
        _status = RECOLO_UPDATER_READ_ONLY;
        return self;
    }
    _status = RECOLO_UPDATER_FAILED;
    NSURL *frameworkURL = [app.privateFrameworksURL URLByAppendingPathComponent:@"Sparkle.framework"];
    NSBundle *framework = [NSBundle bundleWithURL:frameworkURL];
    NSError *error = nil;
    if (![framework loadAndReturnError:&error]) {
        NSLog(@"Recolo: cannot load bundled updater (%@, %ld)", error.domain, (long)error.code);
        return self;
    }
    Class type = [framework classNamed:@"SPUStandardUpdaterController"];
    id<RCController> controller = [(id<RCController>)[type alloc] initWithStartingUpdater:NO
        updaterDelegate:self userDriverDelegate:nil];
    if (!controller || ![controller.updater startUpdater:&error]) {
        NSLog(@"Recolo: cannot start updater (%@, %ld)", error.domain, (long)error.code);
        return self;
    }
    _controller = controller;
    _status = RECOLO_UPDATER_MANUAL;
    return self;
}

/* Sparkle can finish a download while the user is editing. A deferred install
 * stays deferred until another explicit Install and Restart gesture. */
- (BOOL)updater:(id)updater shouldPostponeRelaunchForUpdate:(id)item
    untilInvokingBlock:(void (^)(void))installHandler {
    (void)updater; (void)item;
    if (!self.blocked) return NO;
    self.pendingRestart = installHandler;
    return YES;
}

- (BOOL)validateMenuItem:(NSMenuItem *)item {
    (void)item;
    return !self.blocked && (self.pendingRestart != nil || self.controller.updater.canCheckForUpdates);
}

- (void)checkFromMenu:(id)sender {
    (void)sender;
    if (self.blocked) return;
    if (self.pendingRestart) {
        void (^install)(void) = self.pendingRestart;
        self.pendingRestart = nil;
        install();
    } else if (self.controller.updater.canCheckForUpdates) {
        [self.controller.updater checkForUpdates];
    }
}

- (void)refreshMenu {
    NSMenu *bar = NSApp.mainMenu;
    if (bar.numberOfItems == 0) return;
    NSMenu *menu = [bar itemAtIndex:0].submenu;
    if (!menu) return;
    if (!self.menuItem || self.menuItem.menu != menu) {
        self.menuItem = [menu insertItemWithTitle:@"" action:@selector(checkFromMenu:) keyEquivalent:@"" atIndex:0];
        self.menuItem.target = self;
        [menu insertItem:[NSMenuItem separatorItem] atIndex:1];
    }
    NSString *title = self.pendingRestart ?
        rc_localized(@"安装更新并重新启动", @"Install Update and Restart") :
        rc_localized(@"检查更新…", @"Check for Updates…");
    if (![self.menuItem.title isEqualToString:title]) self.menuItem.title = title;
}

- (uint32_t)performAction:(uint32_t)action blocked:(BOOL)blocked {
    self.blocked = blocked;
    if (!self.controller) return self.status;

    id<RCUpdater> updater = self.controller.updater;
    if (action == RECOLO_UPDATE_DAILY_ON || action == RECOLO_UPDATE_DAILY_OFF) {
        // Sparkle persists this per application. Never reset it at startup.
        updater.automaticallyChecksForUpdates = action == RECOLO_UPDATE_DAILY_ON;
    } else if ((action == RECOLO_UPDATE_CHECK && !self.pendingRestart) ||
               (action == RECOLO_UPDATE_RESTART && self.pendingRestart)) {
        [self checkFromMenu:nil];
    }
    [self refreshMenu];
    if (self.pendingRestart) return RECOLO_UPDATER_RESTART;
    return updater.automaticallyChecksForUpdates ? RECOLO_UPDATER_DAILY : RECOLO_UPDATER_MANUAL;
}
@end

uint32_t recolo_mac_surface_updater(uint32_t action, uint8_t blocked) {
    if (!NSApp) return RECOLO_UPDATER_ABSENT;
    __block uint32_t status = RECOLO_UPDATER_ABSENT;
    void (^work)(void) = ^{
        @autoreleasepool {
            static RCSoftwareUpdates *updates;
            if (!updates) updates = [[RCSoftwareUpdates alloc] init];
            status = [updates performAction:action blocked:blocked != 0];
        }
    };
    if (NSThread.isMainThread) work();
    else dispatch_sync(dispatch_get_main_queue(), work);
    return status;
}

int32_t recolo_mac_surface_app_version(uint8_t *bytes, size_t capacity) {
    @autoreleasepool {
        NSBundle *app = NSBundle.mainBundle;
        if (!bytes || ![app.bundleURL.pathExtension isEqualToString:@"app"]) return 0;
        NSString *version = [app objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
        NSData *data = [version dataUsingEncoding:NSUTF8StringEncoding];
        if (!data.length || data.length > capacity || data.length > INT32_MAX) return 0;
        memcpy(bytes, data.bytes, data.length);
        return (int32_t)data.length;
    }
}
