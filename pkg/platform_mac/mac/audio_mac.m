/* Wave 0 minimal POD C ABI skeleton for macOS offline AudioPlayer (AVFoundation).
 * Compiled with: -std=c23 -fobjc-arc -Wall -Wextra
 * Full AVAudioPlayer playback, rate control, and vault media confinement land in Wave 4.
 */
#include "../platform_abi.h"

#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>

#if !__has_feature(objc_arc)
#error "pkg/platform_mac/mac/audio_mac.m must be compiled with -fobjc-arc"
#endif

static int32_t g_audio_state = RECOLO_AUDIO_IDLE;

int32_t recolo_mac_audio_play(
    const uint8_t *path_ptr,
    size_t path_len,
    float rate
) {
    if (path_ptr == NULL || path_len == 0 || !(rate > 0.0f && rate <= 4.0f)) {
        g_audio_state = RECOLO_AUDIO_FAILED;
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    g_audio_state = RECOLO_AUDIO_PLAYING;
    return RECOLO_PLAT_OK;
}

void recolo_mac_audio_stop(void) {
    g_audio_state = RECOLO_AUDIO_IDLE;
}

int32_t recolo_mac_audio_poll_state(void) {
    return g_audio_state;
}
