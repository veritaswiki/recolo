/* Wave 0 minimal POD C ABI skeleton for macOS SurfaceHost (WKWebView + NSWindow).
 * Compiled with: -std=c23 -fobjc-arc -Wall -Wextra
 * Full WKWebView z-order, WKURLSchemeHandler, focus forwarding, and modal blocking land in Wave 4.
 */
#include "../platform_abi.h"

#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <QuartzCore/QuartzCore.h>
#import <WebKit/WebKit.h>

#if !__has_feature(objc_arc)
#error "pkg/platform_mac/mac/surface_mac.m must be compiled with -fobjc-arc"
#endif

static uint64_t g_attached_window = 0;
static uint32_t g_attached_slot = 0;
static uint64_t g_last_doc_rev = 0;
static bool g_modal_blocked = false;

int32_t recolo_mac_surface_attach(uint64_t win_handle, uint32_t slot_id) {
    if (win_handle == 0) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    g_attached_window = win_handle;
    g_attached_slot = slot_id;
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
    (void)x;
    (void)y;
    (void)corner_radius;
    (void)visible;
    (void)interactive;
    if (width < 0.0f || height < 0.0f) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    if (g_attached_window == 0 || slot_id != g_attached_slot) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_render_document(
    uint64_t doc_rev,
    const uint8_t *html_ptr,
    size_t html_len,
    uint8_t dark_mode
) {
    (void)dark_mode;
    if (html_ptr == NULL && html_len > 0) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    g_last_doc_rev = doc_rev;
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_set_modal_blocked(uint8_t blocked) {
    g_modal_blocked = (blocked != 0);
    return RECOLO_PLAT_OK;
}

void recolo_mac_surface_dispose(void) {
    g_attached_window = 0;
    g_attached_slot = 0;
    g_last_doc_rev = 0;
    g_modal_blocked = false;
}
