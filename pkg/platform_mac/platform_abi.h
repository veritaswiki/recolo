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
void recolo_mac_surface_dispose(void);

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
