import test from 'node:test'
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { canPlay, mixes, music, nextTrack, preferences, trackFor, tracks } from '../shared/focus-library.mjs'

test('catalog references are unique, complete and available offline', () => {
  assert.equal(new Set(tracks.map((t) => t.id)).size, tracks.length)
  assert.equal(new Set(tracks.map((t) => t.title)).size, tracks.length)
  for (const track of music) {
    assert.match(track.id, /^[a-z0-9-]+$/)
    assert.ok(statSync(new URL('../public/focus-audio/' + track.id + '.m4a', import.meta.url)).size > 1024)
  }
  for (const mix of mixes) {
    assert.equal(trackFor(mix.music).kind, 'music')
    assert.equal(trackFor(mix.ambience).kind, 'ambience')
  }
})

test('default is silent, malformed and stale selections are discarded', () => {
  const empty = preferences()
  assert.equal(empty.enabled, false)
  assert.deepEqual(
    preferences({
      enabled: true,
      mode: 'favorites',
      favorites: ['bogus'],
      music: 'amb-pink',
      ambience: 'bach-01',
      musicVolume: -1,
      ambienceVolume: 500,
    }),
    empty,
  )
  assert.deepEqual(preferences({ favorites: ['amb-white', 'missing', 'amb-white'] }).favorites, ['amb-white'])
  assert.equal(preferences({ musicVolume: 0 }).musicVolume, 0)
})

test('playback stays within the selected genre or saved music queue', () => {
  const p = preferences({ music: 'bach-32', favorites: ['amb-pink', 'bach-32', 'ac-ink'] })
  assert.equal(nextTrack(p), 'bach-01')
  assert.equal(nextTrack({ ...p, music: 'bach-01' }, -1), 'bach-32')
  assert.equal(nextTrack({ ...p, mode: 'favorites' }), 'ac-ink')
  assert.equal(nextTrack({ ...p, mode: 'favorites', favorites: ['bach-32'] }), 'bach-32')
  for (const t of music) {
    const next = nextTrack({ ...p, mode: 'shuffle', music: t.id }, 1, () => 0.99999)
    assert.notEqual(next, t.id)
    assert.equal(trackFor(next).category, t.category)
  }
})

test('clock, breaks and hard deadlines gate playback even before a server refresh', () => {
  const p = preferences({ enabled: true, ambience: 'amb-white' })
  const session = { phase: 'focus', status: 'running', phaseEndsAt: null }
  assert.ok(canPlay(p, session))
  assert.ok(!canPlay({ ...p, enabled: false }, session))
  for (const status of ['paused', 'awaiting_next', 'abandoned', 'completed'])
    assert.ok(!canPlay(p, { ...session, status }))
  for (const phase of ['short_break', 'long_break']) {
    assert.ok(!canPlay(p, { ...session, phase }))
    assert.ok(canPlay({ ...p, breaks: true }, { ...session, phase }))
  }
  session.phaseEndsAt = new Date(2000).toISOString()
  assert.ok(canPlay(p, session, 1999))
  assert.ok(!canPlay(p, session, 2000))
})
