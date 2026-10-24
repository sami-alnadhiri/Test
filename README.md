# SceneGuard Safe Watch for Nuvio

SceneGuard sits between Nuvio and your normal addon. It downloads the video once, scans it with a local AI
model (Ollama), and plays a copy with nudity, sex, kissing and toilet/relieving scenes removed.

## Start
1. Double-click start.bat and keep the window open.
2. Open http://localhost:7000, paste your normal addon manifest link (ends in manifest.json), press Save settings.
3. In Nuvio add the "Phone / TV" address printed by start.bat. Keep your normal addon installed too.

## Watching
- Pick a stream called "SceneGuard | ..." in Nuvio. Titles already prepared say "Ready" and start at once.
- When you open an episode, SceneGuard starts preparing the best stream (marked with a star) straight away, so pick that one. A title that is not ready yet answers with an error while it is prepared. Try again when the dashboard says ready.
- The SceneGuard Player opens mpv paused, checks about 24 seconds ahead, then starts. It keeps at least 20 seconds of checked video in reserve and refills to 40 seconds after a hold, so a short slow moment does not turn into stop-start flicker. A quiet "buffering..." note appears only if a hold lasts more than 2 seconds. Already scanned titles start at once.
- Moments the scanner could not read are skipped, never played.
- The filter treats swimwear and underwear as nudity: a swimsuit, bikini, one-piece, swim trunks, boxer shorts or briefs, a bra, knickers, panties or lingerie is skipped even when no other skin is shown. Sexual touching such as spanking, an ass slap or groping counts as sex. This is stricter than bare-skin-only detection.
- A short clean hole between two detected scenes is skipped with them, so the player does not stop in the middle of a scene.
- Before a frame is cut, a second and larger AI model looks at it (Settings > "Second-check model"). It rejects dark rooms, title cards and shirtless men that the fast model mistook for a scene, and it catches intimate scenes the fast model described but did not flag. Each of its calls is limited to 8 seconds; if it cannot answer twice, SceneGuard switches it off for 10 minutes and unloads it, so it can never freeze the scan. While it is off, a flag is kept only when NudeNet, the detail view, or the frame description backs it up.
- Detection rules changed in this version. The first watch after updating discards the old scan and rescans from the start, so the cuts match the new swimwear/underwear policy.
- If playback jumps or behaves strangely, turn off "Start playing while it scans" in the dashboard. The title then plays only after the scan finishes.
- Subtitles marked "(SceneGuard)" appear when the scan has finished. Use those, because other subtitles go out of sync after cuts.

## Be ready before you watch
- "Prepare a title in advance" on the dashboard scans any movie or episode in the background.
- "Prepare the next episode automatically" (on by default) scans the next episode while you watch the current one.
- Only 1080p or smaller files up to the size limit are prepared automatically.

## Make it faster
- Install the second-check model once: ollama pull gemma4:12b. Without it SceneGuard falls back to the small model and warns in the server window. On a small GPU (8 GB or less) the larger model may not fit beside the scanning model; SceneGuard then uses the fast model and NudeNet alone instead of slowing playback.
- Run: node tools/speed-test.mjs "C:\path\to\any-frame.jpg" and use the setting it recommends for "AI requests at once" (4 is the maximum).
- Run ollama ps. Only the scanning model should be loaded, and it should run on the GPU. Stop other models with ollama stop NAME.
- A bigger "Check a frame every" number is faster but can miss very short scenes.
- Background scan jobs pause while the SceneGuard Player is open, so they do not steal the GPU from the Player.

## Limits
- AI is not perfect. It can miss scenes and cut innocent ones. Do not rely on it for children without checking.
- Each scanned title keeps a full copy on disk. Only the newest `keepTitles` titles are kept (3 by default).
- Streams that need special request headers may not play.

## Privacy and safety
- config.json holds your normal addon link, which often contains a debrid key. Keep that file private; it is excluded from git.
- The dashboard and its settings only answer pages opened from this PC or your own network. Other websites are refused.
- The SceneGuard Player opens mpv on this PC, so its play button only works on the PC itself.