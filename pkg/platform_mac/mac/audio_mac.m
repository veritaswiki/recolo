/* Native macOS offline AudioPlayer (AVFoundation).
 * Compiled with: -std=c23 -fobjc-arc -Wall -Wextra
 * Explicitly confined to <vault_root>/media with symlink canonicalization on both ends.
 */
#include "../platform_abi.h"

#include <math.h>
#include <os/lock.h>
#include <string.h>

#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>

#if !__has_feature(objc_arc)
#error "pkg/platform_mac/mac/audio_mac.m must be compiled with -fobjc-arc"
#endif

static os_unfair_lock g_audio_lock = OS_UNFAIR_LOCK_INIT;
static NSURL *g_audio_media_root = nil;
static AVAudioPlayer *g_player = nil;
static int32_t g_audio_state = RECOLO_AUDIO_IDLE;
static uint64_t g_audio_gen = 0uLL;

static BOOL recolo_audio_rel_path_is_safe(const uint8_t *ptr, size_t len) {
    if (ptr == NULL || len < 7u || memcmp(ptr, "media/", 6u) != 0) {
        return NO;
    }
    size_t start = 6u;
    for (size_t i = 6u; i <= len; ++i) {
        if (i == len || ptr[i] == '/') {
            size_t seg_len = i - start;
            if (seg_len == 0u) return NO;
            if (seg_len == 1u && ptr[start] == '.') return NO;
            if (seg_len == 2u && ptr[start] == '.' && ptr[start + 1u] == '.') return NO;
            start = i + 1u;
        } else if (ptr[i] == '\\' || ptr[i] == 0u) {
            return NO;
        }
    }
    return YES;
}

int32_t recolo_mac_audio_set_vault_root(const char *path_utf8) {
    if (path_utf8 == NULL || path_utf8[0] == '\0') {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    NSString *rootStr = [NSString stringWithUTF8String:path_utf8];
    if (rootStr == nil || rootStr.length == 0) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    NSURL *vaultUrl = [[NSURL fileURLWithPath:rootStr isDirectory:YES] URLByResolvingSymlinksInPath];
    NSURL *mediaUrl = [vaultUrl URLByAppendingPathComponent:@"media" isDirectory:YES];
    NSURL *resolvedRoot = mediaUrl.URLByResolvingSymlinksInPath;
    if (resolvedRoot == nil || resolvedRoot.path.length == 0) {
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }

    os_unfair_lock_lock(&g_audio_lock);
    g_audio_media_root = resolvedRoot;
    os_unfair_lock_unlock(&g_audio_lock);
    return RECOLO_PLAT_OK;
}

int32_t recolo_mac_audio_play(
    const uint8_t *path_ptr,
    size_t path_len,
    float rate
) {
    if (!recolo_audio_rel_path_is_safe(path_ptr, path_len) || !isfinite(rate) || !(rate > 0.0f && rate <= 4.0f)) {
        os_unfair_lock_lock(&g_audio_lock);
        g_audio_state = RECOLO_AUDIO_FAILED;
        os_unfair_lock_unlock(&g_audio_lock);
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }

    /* Strip leading "media/" since g_audio_media_root already points to <vault>/media. */
    NSString *subRel = [[NSString alloc] initWithBytes:(path_ptr + 6u)
                                                length:(path_len - 6u)
                                              encoding:NSUTF8StringEncoding];
    if (subRel == nil || subRel.length == 0) {
        os_unfair_lock_lock(&g_audio_lock);
        g_audio_state = RECOLO_AUDIO_FAILED;
        os_unfair_lock_unlock(&g_audio_lock);
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }

    os_unfair_lock_lock(&g_audio_lock);
    NSURL *mediaRoot = g_audio_media_root;
    os_unfair_lock_unlock(&g_audio_lock);

    if (mediaRoot == nil) {
        os_unfair_lock_lock(&g_audio_lock);
        g_audio_state = RECOLO_AUDIO_FAILED;
        os_unfair_lock_unlock(&g_audio_lock);
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }

    /* Canonicalize BOTH root and target with URLByResolvingSymlinksInPath to handle
     * /tmp -> /private/tmp and block symlink escapes out of <vault>/media.
     */
    NSURL *rootResolved = mediaRoot.URLByResolvingSymlinksInPath;
    NSString *rootPath = rootResolved.path ?: @"";
    if (rootPath.length == 0) {
        os_unfair_lock_lock(&g_audio_lock);
        g_audio_state = RECOLO_AUDIO_FAILED;
        os_unfair_lock_unlock(&g_audio_lock);
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }
    NSString *rootPrefix = [rootPath hasSuffix:@"/"] ? rootPath : [rootPath stringByAppendingString:@"/"];

    NSURL *candidate = [rootResolved URLByAppendingPathComponent:subRel isDirectory:NO];
    NSURL *resolvedTarget = candidate.URLByResolvingSymlinksInPath;
    if (resolvedTarget == nil || resolvedTarget.path == nil || ![resolvedTarget.path hasPrefix:rootPrefix]) {
        os_unfair_lock_lock(&g_audio_lock);
        g_audio_state = RECOLO_AUDIO_FAILED;
        os_unfair_lock_unlock(&g_audio_lock);
        return RECOLO_PLAT_ERR_INVALID_ARG;
    }

    /* Claim a monotonic generation and stop any active player before preparing the next one
     * so rapid card flips, replays, or concurrent play/stop calls never overlap audio.
     */
    os_unfair_lock_lock(&g_audio_lock);
    uint64_t my_gen = ++g_audio_gen;
    if (g_player != nil) {
        [g_player stop];
        g_player = nil;
    }
    g_audio_state = RECOLO_AUDIO_IDLE;
    os_unfair_lock_unlock(&g_audio_lock);

    NSError *error = nil;
    AVAudioPlayer *nextPlayer = [[AVAudioPlayer alloc] initWithContentsOfURL:resolvedTarget error:&error];
    if (nextPlayer == nil || error != nil) {
        os_unfair_lock_lock(&g_audio_lock);
        if (g_audio_gen == my_gen) {
            g_audio_state = RECOLO_AUDIO_FAILED;
        }
        os_unfair_lock_unlock(&g_audio_lock);
        return RECOLO_PLAT_ERR_IO;
    }
    nextPlayer.enableRate = YES;
    nextPlayer.rate = rate;
    [nextPlayer prepareToPlay];

    /* Strict stop-before-play under lock with generation check: discard stale player if a newer
     * stop() or play() superseded my_gen while decoding/preparing.
     */
    os_unfair_lock_lock(&g_audio_lock);
    if (g_audio_gen != my_gen) {
        os_unfair_lock_unlock(&g_audio_lock);
        return RECOLO_PLAT_OK;
    }
    if (g_player != nil) {
        [g_player stop];
        g_player = nil;
    }
    if (![nextPlayer play]) {
        g_audio_state = RECOLO_AUDIO_FAILED;
        os_unfair_lock_unlock(&g_audio_lock);
        return RECOLO_PLAT_ERR_IO;
    }
    g_player = nextPlayer;
    g_audio_state = RECOLO_AUDIO_PLAYING;
    os_unfair_lock_unlock(&g_audio_lock);
    return RECOLO_PLAT_OK;
}

void recolo_mac_audio_stop(void) {
    os_unfair_lock_lock(&g_audio_lock);
    ++g_audio_gen;
    if (g_player != nil) {
        [g_player stop];
        g_player = nil;
    }
    g_audio_state = RECOLO_AUDIO_IDLE;
    os_unfair_lock_unlock(&g_audio_lock);
}

int32_t recolo_mac_audio_poll_state(void) {
    os_unfair_lock_lock(&g_audio_lock);
    if (g_player != nil && !g_player.isPlaying && g_audio_state == RECOLO_AUDIO_PLAYING) {
        g_audio_state = RECOLO_AUDIO_IDLE;
    }
    int32_t state = g_audio_state;
    os_unfair_lock_unlock(&g_audio_lock);
    return state;
}
