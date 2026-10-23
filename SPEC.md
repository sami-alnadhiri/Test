Project: SceneGuard Nuvio Addon. A Stremio-protocol addon (Nuvio reads Stremio manifests) that wraps streams from an upstream addon, scans the video locally with an Ollama vision model for nudity, sexual activity and kissing, and serves a cleaned HLS stream with those scenes removed.

Flow: Nuvio -> GET /stream/:type/:id.json -> we call the configured upstream addon(s) for the same id -> for each direct http(s) stream we return a wrapped stream "SceneGuard | <original name> | <state>" pointing to /play/<hash>/index.m3u8. State is Ready, Scanning NN%, or Queued. Streams with infoHash only (torrents) are skipped. Opening a title auto-starts a background scan job.

Pipeline: (a) ffmpeg extracts one frame every `sampleEverySec` seconds, scaled to `frameWidth`, in 5-minute windows; (b) each frame goes to Ollama /api/chat with the image base64, format json, temperature 0, prompt asking for {"nudity":bool,"sex":bool,"kissing":bool,"confidence":0-1}; (c) flagged frames become unsafe ranges, merged if gap <= mergeGapSec, padded padBeforeSec before and padAfterSec after, clamped to the video length; (d) ffmpeg -c copy writes HLS segments (2 s, keep first video + all audio tracks); (e) a custom m3u8 omits every segment overlapping an unsafe range and inserts #EXT-X-DISCONTINUITY at each cut; (f) subtitles endpoint fetches subtitles from upstream, parses SRT/VTT, drops cues inside cuts, shifts later cues earlier by total removed time, returns WebVTT.

Fail-safe: if a frame fails to analyze, retry once, then treat it as unsafe.

Cache: JSON files in ./data/<hash>/ (scan.json, ranges.json, hls/). Resume interrupted scans. Keep only the newest `keepTitles` titles on disk.

Config (config.json, created with defaults): port 7000, host 0.0.0.0, ollamaUrl http://127.0.0.1:11434, model qwen2.5vl:3b, upstreamAddons [] (manifest URLs), sampleEverySec 3, frameWidth 512, categories {nudity:true, sex:true, kissing:true}, minConfidence 0.5, padBeforeSec 4, padAfterSec 3, mergeGapSec 9, keepTitles 3.

Env SCENEGUARD_MOCK=1 replaces the vision call with a fake that flags 20-30 s, for testing without a GPU.

Files: src/server.js, src/config.js, src/addon/{manifest,streams,subtitles}.js, src/scanner/{frames,vision,timeline,jobs}.js, src/cleaner/{hls,playlist}.js, src/store/cache.js, public/dashboard.html, tests/, start.bat, README.md.

Dashboard at / shows jobs, progress, ranges found, settings, and a button to rescan or delete a title.