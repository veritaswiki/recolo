/* Exercise the production update bridge against the packaged Sparkle.framework.
 * This throwaway host never opens a vault, checks the network or starts an install. */
#import <AppKit/AppKit.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../../pkg/platform_mac/platform_abi.h"

#define REQUIRE(cond) do { \
    if (!(cond)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #cond); exit(1); } \
} while (0)

static uint8_t chinese = 0;
uint8_t recolo_mac_surface_chinese(void) { return chinese; }

@protocol UpdateDelegateTest <NSMenuItemValidation>
- (BOOL)updater:(id)updater shouldPostponeRelaunchForUpdate:(id)item
    untilInvokingBlock:(void (^)(void))handler;
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        REQUIRE(argc == 2);
        REQUIRE(recolo_mac_surface_updater(RECOLO_UPDATE_POLL, 0) == RECOLO_UPDATER_ABSENT);
        [NSApplication sharedApplication];
        NSMenu *bar = [[NSMenu alloc] initWithTitle:@"Recolo"];
        NSMenu *menu = [[NSMenu alloc] initWithTitle:@"Recolo"];
        NSMenuItem *root = [bar addItemWithTitle:@"Recolo" action:NULL keyEquivalent:@""];
        root.submenu = menu;
        NSApp.mainMenu = bar;

        uint8_t version[128] = {0};
        REQUIRE(recolo_mac_surface_app_version(version, 1) == 0);
        REQUIRE(recolo_mac_surface_app_version(version, sizeof(version)) == (int32_t)strlen(argv[1]));
        REQUIRE(memcmp(version, argv[1], strlen(argv[1])) == 0);
        REQUIRE(recolo_mac_surface_updater(RECOLO_UPDATE_POLL, 0) == RECOLO_UPDATER_MANUAL);
        REQUIRE(menu.numberOfItems >= 2);
        NSInteger count = menu.numberOfItems;
        NSMenuItem *item = [menu itemAtIndex:0];
        REQUIRE([item.title isEqualToString:@"Check for Updates…"]);
        REQUIRE(recolo_mac_surface_updater(RECOLO_UPDATE_DAILY_ON, 0) == RECOLO_UPDATER_DAILY);
        REQUIRE(recolo_mac_surface_updater(RECOLO_UPDATE_POLL, 0) == RECOLO_UPDATER_DAILY);
        chinese = 1;
        REQUIRE(recolo_mac_surface_updater(RECOLO_UPDATE_DAILY_OFF, 0) == RECOLO_UPDATER_MANUAL);
        REQUIRE([item.title isEqualToString:@"检查更新…"]);
        REQUIRE(menu.numberOfItems == count);

        id<UpdateDelegateTest> bridge = (id<UpdateDelegateTest>)item.target;
        REQUIRE(bridge != nil);
        __block int installs = 0;
        void (^install)(void) = ^{ installs++; };
        REQUIRE(![bridge updater:nil shouldPostponeRelaunchForUpdate:nil untilInvokingBlock:install]);
        REQUIRE(recolo_mac_surface_updater(RECOLO_UPDATE_POLL, 1) == RECOLO_UPDATER_MANUAL);
        REQUIRE(![bridge validateMenuItem:item]);
        REQUIRE([bridge updater:nil shouldPostponeRelaunchForUpdate:nil untilInvokingBlock:install]);
        REQUIRE(recolo_mac_surface_updater(RECOLO_UPDATE_RESTART, 1) == RECOLO_UPDATER_RESTART);
        REQUIRE([item.title isEqualToString:@"安装更新并重新启动"]);
        REQUIRE(recolo_mac_surface_updater(RECOLO_UPDATE_POLL, 0) == RECOLO_UPDATER_RESTART);
        REQUIRE([bridge validateMenuItem:item] && installs == 0);
        REQUIRE(recolo_mac_surface_updater(RECOLO_UPDATE_RESTART, 0) == RECOLO_UPDATER_MANUAL);
        REQUIRE(recolo_mac_surface_updater(RECOLO_UPDATE_RESTART, 0) == RECOLO_UPDATER_MANUAL);
        REQUIRE(installs == 1 && menu.numberOfItems == count);
        puts("PASS bundled Sparkle, app version, bilingual menu, opt-in/out and one deferred restart");
    }
    return 0;
}
