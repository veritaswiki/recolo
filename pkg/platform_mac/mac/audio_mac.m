/* ARC AVFoundation bridge. Paths are vault-relative and are revalidated before opening. */
#include "../platform_abi.h"
#include <string.h>
#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>

#if !__has_feature(objc_arc)
#error "audio_mac.m requires ARC"
#endif

static AVAudioPlayer *g_player;
static int32_t g_audio_state = RECOLO_AUDIO_IDLE;

static BOOL recolo_audio_path_is_safe(const uint8_t *ptr, size_t len) {
    if (ptr == NULL || len < 6 || memcmp(ptr, "media/", 6) != 0) return NO;
    size_t start = 6;
    for (size_t i = 6; i <= len; ++i) {
        if (i == len || ptr[i] == '/') {
            size_t n = i - start;
            if (n == 0 || (n == 1 && ptr[start] == '.') || (n == 2 && ptr[start] == '.' && ptr[start + 1] == '.')) return NO;
            start = i + 1;
        } else if (ptr[i] == '\\' || ptr[i] == 0) return NO;
    }
    return YES;
}

int32_t recolo_mac_audio_play(const uint8_t *path_ptr, size_t path_len, float rate) {
    if (!recolo_audio_path_is_safe(path_ptr, path_len) || !(rate > 0.0f && rate <= 4.0f)) { g_audio_state = RECOLO_AUDIO_FAILED; return RECOLO_PLAT_ERR_INVALID_ARG; }
    NSString *relative = [[NSString alloc] initWithBytes:path_ptr length:path_len encoding:NSUTF8StringEncoding];
    if (relative == nil) { g_audio_state = RECOLO_AUDIO_FAILED; return RECOLO_PLAT_ERR_INVALID_ARG; }
    /* The app sets the current vault as its working directory before entering the host. */
    NSURL *url = [NSURL fileURLWithPath:[[[NSFileManager defaultManager] currentDirectoryPath] stringByAppendingPathComponent:relative]];
    NSURL *resolved = url.URLByResolvingSymlinksInPath;
    NSString *root = [[[[NSFileManager defaultManager] currentDirectoryPath] stringByAppendingPathComponent:@"media"] stringByStandardizingPath];
    if (![resolved.path hasPrefix:[root stringByAppendingString:@"/"]]) { g_audio_state = RECOLO_AUDIO_FAILED; return RECOLO_PLAT_ERR_INVALID_ARG; }
    NSError *error = nil;
    g_player = [[AVAudioPlayer alloc] initWithContentsOfURL:resolved error:&error];
    if (g_player == nil || error != nil) { g_audio_state = RECOLO_AUDIO_FAILED; return RECOLO_PLAT_ERR_IO; }
    g_player.enableRate = YES; g_player.rate = rate;
    if (![g_player play]) { g_audio_state = RECOLO_AUDIO_FAILED; return RECOLO_PLAT_ERR_IO; }
    g_audio_state = RECOLO_AUDIO_PLAYING; return RECOLO_PLAT_OK;
}

void recolo_mac_audio_stop(void) { [g_player stop]; g_player = nil; g_audio_state = RECOLO_AUDIO_IDLE; }
int32_t recolo_mac_audio_poll_state(void) { if (g_player != nil && !g_player.isPlaying && g_audio_state == RECOLO_AUDIO_PLAYING) g_audio_state = RECOLO_AUDIO_IDLE; return g_audio_state; }
