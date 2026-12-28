# Offline QA signals

Each file is the same mono 1 kHz test tone with a short fade at either end.
The source lasts 1.80 seconds and peaks near −30 dBFS. Compressed streams
can have encoder delay and padding. These files are synthetic test data only.
They are outside the application bundle. Start at a low listening volume.

To regenerate in an empty directory with FFmpeg, run

```bash
for ext in mp3 m4a wav flac opus; do
  ffmpeg -v error -n -nostdin -f lavfi \
    -i 'sine=frequency=1000:duration=1.8:sample_rate=24000' -ac 1 \
    -af 'volume=0.25,afade=t=in:st=0:d=0.08,afade=t=out:st=1.72:d=0.08' \
    -map_metadata -1 "check.$ext"
done
```

FFmpeg is unnecessary to create the QA vault or to verify its backup.
