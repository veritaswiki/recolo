#ifndef RECOLO_PLATFORM_ABI_H
#define RECOLO_PLATFORM_ABI_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum {
    RECOLO_PLAT_OK = 0,
    RECOLO_PLAT_ERR_UNSUPPORTED = -1,
    RECOLO_PLAT_ERR_INVALID_ARG = -2,
    RECOLO_PLAT_ERR_IO = -3,
    RECOLO_PLAT_ERR_INTERNAL = -4,
};

enum {
    RECOLO_AUDIO_IDLE = 0,
    RECOLO_AUDIO_PLAYING = 1,
    RECOLO_AUDIO_PAUSED = 2,
    RECOLO_AUDIO_FAILED = 3,
};

enum {
    RECOLO_KEY_NONE = 0,
    RECOLO_KEY_SPACE = 1,
    RECOLO_KEY_RATING_1 = 2,
    RECOLO_KEY_RATING_2 = 3,
    RECOLO_KEY_RATING_3 = 4,
    RECOLO_KEY_RATING_4 = 5,
    RECOLO_KEY_REPLAY_AUDIO = 6,
    RECOLO_KEY_CMD_Z = 7,
    RECOLO_KEY_CMD_K = 8,
    RECOLO_KEY_SUSPEND = 9,
    RECOLO_KEY_BURY = 10,
    RECOLO_KEY_CMD_S = 11,
    RECOLO_KEY_CMD_1 = 12,
    RECOLO_KEY_CMD_2 = 13,
    RECOLO_KEY_CMD_3 = 14,
    RECOLO_KEY_CMD_4 = 15,
    RECOLO_KEY_CMD_5 = 16,
    RECOLO_KEY_CMD_N = 17,
    RECOLO_KEY_CMD_B = 18,
    RECOLO_KEY_CMD_I = 19,
    RECOLO_KEY_CMD_BACK = 20,
    RECOLO_KEY_CMD_FORWARD = 21,
    RECOLO_KEY_CMD_SHIFT_F = 22,
    RECOLO_KEY_ESCAPE = 23,
    RECOLO_KEY_CMD_6 = 24,
    RECOLO_KEY_CMD_COMMA = 25,
    RECOLO_KEY_EDIT = 26,
    RECOLO_KEY_LAST = RECOLO_KEY_EDIT,
};

/* GUI initialization is never called by --smoke, data tools, or platform tests.
 * Returns 0 for headless, 1 for Linux, 2 for AppKit. */
int32_t recolo_mac_surface_desktop_init(uint32_t tick);
/* Only the packaged Mac GUI starts an updater. CLI tools and vaults never do. */
enum {
    RECOLO_UPDATE_POLL, RECOLO_UPDATE_CHECK, RECOLO_UPDATE_DAILY_ON,
    RECOLO_UPDATE_DAILY_OFF, RECOLO_UPDATE_RESTART
};
enum {
    RECOLO_UPDATER_ABSENT, RECOLO_UPDATER_READ_ONLY, RECOLO_UPDATER_FAILED,
    RECOLO_UPDATER_MANUAL, RECOLO_UPDATER_DAILY, RECOLO_UPDATER_RESTART
};
uint32_t recolo_mac_surface_updater(uint32_t action, uint8_t blocked);
int32_t recolo_mac_surface_app_version(uint8_t *bytes, size_t capacity);
/* AppKit content coordinates, in points. 0 means no usable measurement. */
uint32_t recolo_mac_surface_controls_leading(uint64_t win_handle);
void recolo_mac_surface_preferences(uint8_t chinese, uint8_t reduced_motion);
uint8_t recolo_mac_surface_chinese(void);
void recolo_mac_surface_prepare(uint64_t revision, const uint8_t *body, size_t length);
/* The first five words hold the revision plus width, height, texture, warnings.
 * With nine words the final four describe the optional second side. */
int32_t recolo_mac_surface_take_frame(uint64_t *metadata, size_t count);
int32_t recolo_mac_surface_choose(uint32_t purpose, const char *start,
                                  const char *suggested, uint8_t *path, size_t capacity);

/* SurfaceHost POD C ABI */
int32_t recolo_mac_surface_set_vault_root(const char *path_utf8);
int32_t recolo_mac_surface_set_katex_root(const char *path_utf8);
int32_t recolo_mac_surface_attach(uint64_t win_handle, uint32_t slot_id);
int32_t recolo_mac_surface_sync_placement(
    uint32_t slot_id,
    float x,
    float y,
    float width,
    float height,
    float corner_radius,
    uint8_t visible,
    uint8_t interactive
);
int32_t recolo_mac_surface_render_document(
    uint64_t doc_rev,
    const uint8_t *html_ptr,
    size_t html_len,
    uint8_t dark_mode
);
int32_t recolo_mac_surface_set_modal_blocked(uint8_t blocked);
int32_t recolo_mac_surface_is_visible(void);
int32_t recolo_mac_surface_poll_key(void);
int32_t recolo_mac_surface_inject_key(int32_t key_code);
int32_t recolo_mac_surface_capture_snapshot(uint32_t external_slot);
void recolo_mac_surface_dispose(void);

/* AudioPlayer POD C ABI */
int32_t recolo_mac_audio_set_vault_root(const char *path_utf8);
int32_t recolo_mac_audio_play(
    const uint8_t *path_ptr,
    size_t path_len,
    float rate
);
void recolo_mac_audio_stop(void);
int32_t recolo_mac_audio_poll_state(void);

#ifdef __cplusplus
}
#endif

#endif /* RECOLO_PLATFORM_ABI_H */
