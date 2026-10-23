# SceneGuard Safe Watch for Nuvio

SceneGuard sits between Nuvio and your normal addon. It downloads the video once, scans it with a local AI
model (Ollama), and plays a copy with nudity, sex and kissing scenes removed.

## Start
1. Double-click start.bat and keep the window open.
2. Open http://localhost:7000, paste your normal addon manifest link (ends in manifest.json), press Save settings.
3. In Nuvio add the "Phone / TV" address printed by start.bat. Keep your normal addon installed too.

## Watching
- Pick a stream called "SceneGuard | ..." in Nuvio. Titles already prepared say "Ready" and start at once.
- When you open an episode, SceneGuard starts preparing the best stream (marked with a star) straight away, so pick that one. A title that is not ready yet answers with an error while it is prepared. Try again when the dashboard says ready.
- If playback jumps or behaves strangely, turn off "Start playing while it scans" in the dashboard. The title then plays only after the scan finishes.
- Subtitles marked "(SceneGuard)" appear when the scan has finished. Use those, because other subtitles go out of sync after cuts.

## Be ready before you watch
- "Prepare a title in advance" on the dashboard scans any movie or episode in the background.
- "Prepare the next episode automatically" (on by default) scans the next episode while you watch the current one.
- Only 1080p or smaller files up to the size limit are prepared automatically.

## Make it faster
- Run: node tools/speed-test.mjs "C:\path\to\any-frame.jpg" and use the setting it recommends for "AI requests at once".
- Run ollama ps. Only the scanning model should be loaded, and it should run on the GPU. Stop other models with ollama stop NAME.
- A bigger "Check a frame every" number is faster but can miss very short scenes.

## Limits
- AI is not perfect. It can miss scenes and cut innocent ones. Do not rely on it for children without checking.
- Each scanned title keeps a full copy on disk. Only the newest 3 are kept.
- Streams that need special request headers may not play.