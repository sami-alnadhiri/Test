export const manifest = {
  id: 'community.sceneguard',
  version: '1.0.0',
  name: 'SceneGuard Safe Watch',
  description: 'Wraps your streams and removes nudity, sex, kissing and toilet scenes using a local AI model.',
  resources: ['stream', 'subtitles'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: [],
};

export function registerManifest(app) {
  app.get('/manifest.json', (req, res) => {
    res.json(manifest);
  });
}