import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSizeGB, scoreStream, pickStream, nextEpisodeId, buildTitleId } from '../src/addon/prepare.js';
import { sanitize } from '../src/config.js';

test('parseSizeGB reads GB, MB and TB', () => {
  assert.equal(parseSizeGB('x 💾 2.13 GB y'), 2.13);
  assert.ok(Math.abs(parseSizeGB('700 MB') - 700 / 1024) < 1e-9);
  assert.equal(parseSizeGB('no size here'), null);
});

test('pickStream prefers a small 1080p h264 over 4K DV and rejects huge files', () => {
  const streams = [
    { name: '[AD+] Torrentio 4k DV', title: 'Show.S01E02.2160p.WEB-DL.DV.HDR\n👤 100 💾 14 GB', url: 'http://a/1' },
    { name: '[AD+] Torrentio 1080p', title: 'Show S01E02 1080p WEB h264-ETHEL\n👤 740 💾 2.13 GB', url: 'http://a/2' },
    { name: 'Torrent', infoHash: 'abc' },
  ];
  assert.equal(pickStream(streams, 6).url, 'http://a/2');
  assert.equal(pickStream([streams[0]], 6), null);
  assert.equal(pickStream([{ name: 'x', title: '1080p 9 GB', url: 'http://a/3' }], 6), null);
  assert.equal(scoreStream({ name: 'torrent only', infoHash: 'x' }), -Infinity);
});

test('nextEpisodeId only works for episode ids', () => {
  assert.equal(nextEpisodeId('tt0944947:1:2'), 'tt0944947:1:3');
  assert.equal(nextEpisodeId('tt0111161'), null);
  assert.equal(nextEpisodeId(undefined), null);
});

test('buildTitleId accepts ids and links, movie or episode', () => {
  assert.deepEqual(buildTitleId({ imdb: 'https://www.imdb.com/title/tt0111161/', season: '', episode: '' }), { type: 'movie', id: 'tt0111161' });
  assert.deepEqual(buildTitleId({ imdb: 'tt0944947', season: '1', episode: '3' }), { type: 'series', id: 'tt0944947:1:3' });
  assert.equal(buildTitleId({ imdb: 'hello' }), null);
});

test('config: new settings have safe defaults and limits', () => {
  const c = sanitize({});
  assert.equal(c.aiParallel, 4);
  assert.equal(c.liveMode, false);
  assert.equal(c.prefetchNext, true);
  assert.equal(c.frameWidth, 384);
  assert.equal(sanitize({ aiParallel: 9 }).aiParallel, 4);
  assert.equal(sanitize({ liveMode: true }).liveMode, true);
});