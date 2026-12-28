/* Cross-platform Linux headless C11 stub for `recolo.platform.mac` POD C ABI.
 * Compiled with: -std=c11 -Wall -Wextra
 * Mirrors all validation, modal visibility, vault-root confinement, and key-ring semantics
 * for deterministic Linux headless tests.
 */
#include "../linux/linux_host.h"

#include <math.h>
#include <string.h>

#define RECOLO_STUB_KEY_RING_CAP 64u
#define RECOLO_STUB_PATH_CAP 4096u

uint32_t recolo_mac_surface_controls_leading(uint64_t win_handle) {
    (void)win_handle;
    return 0;
}

static char g_stub_surface_vault_root[RECOLO_STUB_PATH_CAP];
static char g_stub_surface_katex_root[RECOLO_STUB_PATH_CAP];
static char g_stub_audio_vault_root[RECOLO_STUB_PATH_CAP];
static uint64_t g_stub_window = 0uLL;
static uint32_t g_stub_slot = 0u;
static uint64_t g_stub_doc_rev = 0uLL;
static uint8_t g_stub_dark_mode = 1u;
static bool g_stub_visible = false;
static bool g_stub_interactive = false;
static bool g_stub_modal_blocked = false;
static bool g_stub_effective_visible = false;
static uint32_t g_stub_last_snapshot_slot = 0u;

static int32_t g_stub_key_ring[RECOLO_STUB_KEY_RING_CAP];
static uint32_t g_stub_key_head = 0u;
static uint32_t g_stub_key_tail = 0u;

static int32_t g_stub_audio_state = RECOLO_AUDIO_IDLE;

static bool stub_copy_path(char *dst, size_t dst_cap, const char *src) {
    if (src == NULL || src[0] == '\0') {
        return false;
    }
    size_t len = strlen(src);
    if (len == 0u || len >= dst_cap) {
        return false;
    }
    memcpy(dst, src, len + 1u);
    return true;
}

static bool stub_audio_path_is_safe(const uint8_t *ptr, size_t len) {
    if (ptr == NULL || len < 7u || memcmp(ptr, "media/", 6u) != 0) {
        return false;
    }
    size_t start = 6u;
    for (size_t i = 6u; i <= len; ++i) {
        if (i == len || ptr[i] == '/') {
            size_t seg_len = i - start;
            if (seg_len == 0u) return false;
            if (seg_len == 1u && ptr[start] == '.') return false;
            if (seg_len == 2u && ptr[start] == '.' && ptr[start + 1u] == '.') return false;
            start = i + 1u;
        } else if (ptr[i] == '\\' || ptr[i] == 0u) {
            return false;
        }
    }
    return true;
}

static void stub_update_effective_visible(void) {
    g_stub_effective_visible = g_stub_visible && !g_stub_modal_blocked;
}

int32_t recolo_mac_surface_set_vault_root(const char *path_utf8) {
    if (!stub_copy_path(g_stub_surface_vault_root, sizeof(g_stub_surface_vault_root), path_utf8)) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_set_katex_root(const char *path_utf8) {
    if (!stub_copy_path(g_stub_surface_katex_root, sizeof(g_stub_surface_katex_root), path_utf8)) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_attach(uint64_t win_handle, uint32_t slot_id) {
    if (win_handle == 0uLL) {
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
    if (!isfinite(x) || !isfinite(y) || !isfinite(width) || !isfinite(height) || !isfinite(corner_radius)) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    if (width < 0.0f || height < 0.0f) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    if (g_stub_window == 0uLL || slot_id != g_stub_slot) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
#if RECOLO_LINUX_GUI
    if (rl_live() && visible && width > 0.0f) rl_place(g_stub_window, width, g_stub_surface_vault_root);
#endif
    g_stub_visible = (visible != 0u);
    g_stub_interactive = (interactive != 0u);
    stub_update_effective_visible();
    return RECOLO_PLAT_OK;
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
#if RECOLO_LINUX_GUI
    if (rl_live()) return rl_document(doc_rev, html_ptr, html_len, dark_mode != 0);
#endif
    g_stub_doc_rev = doc_rev;
    g_stub_dark_mode = (dark_mode != 0u) ? 1u : 0u;
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_set_modal_blocked(uint8_t blocked) {
    g_stub_modal_blocked = (blocked != 0u);
    stub_update_effective_visible();
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_poll_key(void) {
    if (g_stub_key_head == g_stub_key_tail) {
        return RECOLO_KEY_NONE;
    }
    int32_t out = g_stub_key_ring[g_stub_key_head];
    g_stub_key_head = (g_stub_key_head + 1u) % RECOLO_STUB_KEY_RING_CAP;
    return out;
}

int32_t recolo_mac_surface_inject_key(int32_t key_code) {
    if (key_code <= RECOLO_KEY_NONE || key_code > RECOLO_KEY_LAST) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    uint32_t next_tail = (g_stub_key_tail + 1u) % RECOLO_STUB_KEY_RING_CAP;
    if (next_tail == g_stub_key_head) {
        g_stub_key_head = (g_stub_key_head + 1u) % RECOLO_STUB_KEY_RING_CAP;
    }
    g_stub_key_ring[g_stub_key_tail] = key_code;
    g_stub_key_tail = next_tail;
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_surface_capture_snapshot(uint32_t external_slot) {
    if (g_stub_window == 0uLL) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    g_stub_last_snapshot_slot = external_slot;
    return RECOLO_PLAT_OK;
}

void recolo_mac_surface_dispose(void) {
#if RECOLO_LINUX_GUI
    if (rl_live()) rl_dispose();
#endif
    g_stub_window = 0uLL;
    g_stub_slot = 0u;
    g_stub_doc_rev = 0uLL;
    g_stub_dark_mode = 1u;
    g_stub_visible = false;
    g_stub_interactive = false;
    g_stub_modal_blocked = false;
    g_stub_effective_visible = false;
    g_stub_last_snapshot_slot = 0u;
    g_stub_key_head = 0u;
    g_stub_key_tail = 0u;
}

int32_t recolo_mac_audio_set_vault_root(const char *path_utf8) {
    if (!stub_copy_path(g_stub_audio_vault_root, sizeof(g_stub_audio_vault_root), path_utf8)) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_audio_play(
    const uint8_t *path_ptr,
    size_t path_len,
    float rate
) {
    if (g_stub_audio_vault_root[0] == '\0'
        || !stub_audio_path_is_safe(path_ptr, path_len)
        || !isfinite(rate)
        || !(rate > 0.0f && rate <= 4.0f)) {
        g_stub_audio_state = RECOLO_AUDIO_FAILED;
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
#if RECOLO_LINUX_GUI
    if (rl_live()) return rl_play(g_stub_audio_vault_root, path_ptr, path_len, rate);
#endif
    g_stub_audio_state = RECOLO_AUDIO_PLAYING;
    return RECOLO_PLAT_OK;
}

void recolo_mac_audio_stop(void) {
#if RECOLO_LINUX_GUI
    if (rl_live()) rl_stop();
#endif
    g_stub_audio_state = RECOLO_AUDIO_IDLE;
}

int32_t recolo_mac_audio_poll_state(void) {
#if RECOLO_LINUX_GUI
    if (rl_live()) return rl_audio_state();
#endif
    return g_stub_audio_state;
}

/* Exposes effective visibility (visible && !modal_blocked) for cross-platform contract checks. */
int32_t recolo_mac_surface_is_visible(void) {
    (void)g_stub_surface_vault_root;
    (void)g_stub_surface_katex_root;
    (void)g_stub_doc_rev;
    (void)g_stub_dark_mode;
    (void)g_stub_interactive;
    (void)g_stub_last_snapshot_slot;
    return g_stub_effective_visible ? 1 : 0;
}
