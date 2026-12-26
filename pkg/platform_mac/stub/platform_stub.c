/* Cross-platform Linux headless C11 stub for `recolo.platform.mac` POD C ABI.
 * Compiled with: -std=c11 -Wall -Wextra
 */
#include "../platform_abi.h"

#include <string.h>

static uint64_t g_stub_window = 0;
static uint32_t g_stub_slot = 0;
static uint64_t g_stub_doc_rev = 0;
static bool g_stub_modal_blocked = false;
static int32_t g_stub_audio_state = RECOLO_AUDIO_IDLE;

int32_t recolo_mac_surface_attach(uint64_t win_handle, uint32_t slot_id) {
    if (win_handle == 0) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    g_stub_window = win_handle;
    g_stub_slot = slot_id;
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
    if (g_stub_window == 0 || slot_id != g_stub_slot) {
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
    g_stub_doc_rev = doc_rev;
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_set_modal_blocked(uint8_t blocked) {
    g_stub_modal_blocked = (blocked != 0);
    return RECOLO_PLAT_OK;
}

void recolo_mac_surface_dispose(void) {
    g_stub_window = 0;
    g_stub_slot = 0;
    g_stub_doc_rev = 0;
    g_stub_modal_blocked = false;
}

int32_t recolo_mac_audio_play(
    const uint8_t *path_ptr,
    size_t path_len,
    float rate
) {
    if (path_ptr == NULL || path_len == 0 || !(rate > 0.0f && rate <= 4.0f) ||
        path_len < 6 || memcmp(path_ptr, "media/", 6) != 0) {
        g_stub_audio_state = RECOLO_AUDIO_FAILED;
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    size_t segment_start = 6;
    for (size_t i = 6; i <= path_len; ++i) {
        if (i == path_len || path_ptr[i] == '/') {
            size_t segment_len = i - segment_start;
            if (segment_len == 0 || (segment_len == 1 && path_ptr[segment_start] == '.') ||
                (segment_len == 2 && path_ptr[segment_start] == '.' && path_ptr[segment_start + 1] == '.')) {
                g_stub_audio_state = RECOLO_AUDIO_FAILED;
                return RECOLO_PLAT_ERR_INVALID_ARG;
            }
            segment_start = i + 1;
        } else if (path_ptr[i] == '\\' || path_ptr[i] == 0) {
            g_stub_audio_state = RECOLO_AUDIO_FAILED;
            return RECOLO_PLAT_ERR_INVALID_ARG;
        }
    }
    g_stub_audio_state = RECOLO_AUDIO_PLAYING;
    return RECOLO_PLAT_OK;
}

void recolo_mac_audio_stop(void) {
    g_stub_audio_state = RECOLO_AUDIO_IDLE;
}

int32_t recolo_mac_audio_poll_state(void) {
    return g_stub_audio_state;
}
