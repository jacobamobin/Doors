import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laneLine, ownProfiles, profilesFromServer, shortName, tileStatus } from './profiles';

test('lane lines read as sentences', () => {
  assert.equal(laneLine('Lane 13: search_web linkedin faris-abuain'), 'Searching LinkedIn for Faris A.');
  assert.equal(laneLine('Reading Web: Lane 2: fetch_page https://www.devpost.com/software/x'), 'Reading devpost.com');
  assert.equal(laneLine('Reading Devpost: jacobamobin'), null);
  assert.equal(shortName('ada-lovelace-1a2b3c'), 'Ada L.');
});

test('own profiles: only a row says read; other people\'s pages do not count', () => {
  const rows = [
    { kind: 'devpost profile', label: 'Reading Devpost: jacobamobin', status: 'cached', url: 'https://devpost.com/jacobamobin', depth: 0 },
    { kind: 'devpost profile', label: 'Reading Devpost: someone', status: 'done', url: 'https://devpost.com/someone', depth: 1 },
    { kind: 'github profile', label: 'Reading GitHub: jacobamobin', status: 'done', url: 'https://github.com/jacobamobin', depth: 1 },
    { kind: 'agent relationship', label: 'Agent relationship', status: 'done', url: 'https://www.linkedin.com/posts/someone_activity-1', depth: 3 },
    { kind: 'instagram profile', label: 'Reading Instagram: jacob', status: 'failed', title: 'Log in to Instagram', url: 'https://instagram.com/jacob', depth: 0 },
  ];
  const p = ownProfiles(rows, { Devpost: 'https://devpost.com/jacobamobin', GitHub: 'jacobamobin' });
  // Instagram: no known handle, so the row is a search hit, not yours
  assert.deepEqual(p.map((x) => x.state), ['recalled', 'read', 'none', 'none', 'none']);
  assert.equal(ownProfiles(rows, { Instagram: 'jacob' })[3].state, 'blocked');
});

test('own profiles from core: its statuses are the truth (LinkedIn recalled, not "not found")', () => {
  const list = profilesFromServer([
    { platform: 'devpost', url: 'https://devpost.com/jane', status: 'recalled' },
    { platform: 'github', url: null, status: 'not linked' },
    { platform: 'linkedin', url: 'https://linkedin.com/in/jane', status: 'unread' },
    { platform: 'linkedin', url: 'https://linkedin.com/in/jane', status: 'recalled' },
    { platform: 'instagram', url: 'https://instagram.com/jane', status: 'blocked' },
  ]);
  assert.deepEqual(list.map((p) => [p.site, p.state]), [['Devpost', 'recalled'], ['GitHub', 'notlinked'], ['LinkedIn', 'recalled'], ['Instagram', 'blocked'], ['TikTok', 'none']]);
});

test('own profiles from core: a "not attached" same-name hit never says Reading or Read', () => {
  const list = profilesFromServer([
    { platform: 'instagram', url: 'https://www.instagram.com/mayasiiingh/', status: 'not attached' },
    { platform: 'tiktok', url: null, status: 'not linked' },
    { platform: 'linkedin', url: 'https://www.linkedin.com/in/maya-singh/', status: 'not attached' },
    { platform: 'linkedin', url: 'https://www.linkedin.com/in/mayasingh-mpp/', status: 'blocked' },
    { platform: 'linkedin', url: 'https://www.linkedin.com/in/mayasingh95/', status: 'not attached' },
  ]);
  assert.deepEqual(list.map((p) => [p.site, p.state]), [['Devpost', 'none'], ['GitHub', 'none'], ['LinkedIn', 'blocked'], ['Instagram', 'unconfirmed'], ['TikTok', 'notlinked']]);
});

test('a tile says the same in the ring and the panel: a count, else Reading, else the status (none when not found)', () => {
  assert.deepEqual(tileStatus(3, true, 'none'), { n: 3, word: null });
  assert.deepEqual(tileStatus(0, true, 'none'), { n: null, word: 'Reading' });
  assert.deepEqual(tileStatus(0, false, 'none'), { n: null, word: null });
  assert.deepEqual(tileStatus(0, false, 'blocked').n, null);
  assert.ok(tileStatus(0, false, 'notlinked').word);
});
