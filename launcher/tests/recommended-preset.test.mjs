import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const mainTs = readFileSync(join(here, '..', 'src', 'main.ts'), 'utf8')

function extractBlock(source, marker) {
  const start = source.indexOf(marker)
  assert.notEqual(start, -1, `Could not find ${marker} in launcher/src/main.ts`)
  const closeParen = source.indexOf(')', start + marker.length)
  assert.notEqual(closeParen, -1, `Could not find closing paren for ${marker}`)
  let openBrace = source.indexOf('{', closeParen)
  assert.notEqual(openBrace, -1, `Could not find opening brace for ${marker}`)
  // Skip an object return type annotation like `): { a: string; b: string } | null {`.
  const beforeBrace = source.slice(closeParen + 1, openBrace)
  if (/^\s*:\s*$/.test(beforeBrace)) {
    const closeType = source.indexOf('}', openBrace)
    assert.notEqual(closeType, -1, `Could not find closing brace for return type of ${marker}`)
    openBrace = source.indexOf('{', closeType + 1)
    assert.notEqual(openBrace, -1, `Could not find body brace for ${marker}`)
  }
  let depth = 0
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  assert.fail(`Unclosed block for ${marker}`)
}

function stripSimpleTs(code) {
  const fnMatch = code.match(/^function\s+(\w+)\s*\(([^)]*)\)/)
  assert.ok(fnMatch, `Unexpected function signature:\n${code}`)
  const [, name, params] = fnMatch
  const cleanParams = params
    .split(',')
    .map(p => p.replace(/:\s*[^,=]+/, '').trim())
    .filter(Boolean)
    .join(', ')
  const afterParen = fnMatch[0].length
  let bodyOpen = code.indexOf('{', afterParen)
  if (/^\s*:\s*$/.test(code.slice(afterParen, bodyOpen))) {
    const closeType = code.indexOf('}', bodyOpen)
    bodyOpen = code.indexOf('{', closeType + 1)
  }
  return `function ${name}(${cleanParams}) ${code.slice(bodyOpen)}`
}

const fnSource = [
  stripSimpleTs(extractBlock(mainTs, 'function parseResolutionHeight(')),
  stripSimpleTs(extractBlock(mainTs, 'function isUpscalerActive(')),
  stripSimpleTs(extractBlock(mainTs, 'function recommendedPreset(')),
].join('\n')

function loadHelpers({ vramGb = 0, resolution = 'default', upscaler = 'off' } = {}) {
  const hardware = { vramBytes: vramGb * 2 ** 30 }
  const config = { launch: { resolution } }
  const settingValue = key => (key === 'upscaler' ? upscaler : 'default')
  // eslint-disable-next-line no-new-func
  return new Function(
    'hardware',
    'config',
    'settingValue',
    `${fnSource}\nreturn { parseResolutionHeight, isUpscalerActive, recommendedPreset };`,
  )(hardware, config, settingValue)
}

test('parseResolutionHeight handles valid and edge-case inputs', () => {
  const { parseResolutionHeight } = loadHelpers()
  assert.equal(parseResolutionHeight('1280x720'), 720)
  assert.equal(parseResolutionHeight('1920x1080'), 1080)
  assert.equal(parseResolutionHeight('2560×1440'), 1440)
  assert.equal(parseResolutionHeight('3840X2160'), 2160)
  assert.equal(parseResolutionHeight(' 1920 x 1080 '), 1080)
  for (const bad of [
    'default',
    'auto',
    'Auto',
    '',
    '   ',
    '0x1080',
    '1920x0',
    '0x0',
    '-1920x1080',
    '1920x-1080',
    '1920',
    '1920x1080x60',
    'bad',
  ]) {
    assert.equal(parseResolutionHeight(bad), null, `input=${JSON.stringify(bad)}`)
  }
})

test('isUpscalerActive normalizes case and whitespace', () => {
  const { isUpscalerActive } = loadHelpers()
  for (const active of ['dlss', 'DLSS', ' dlss ', 'fsr', ' FSR ', 'xess', 'XeSS', 'auto', 'AUTO', 'default', 'Default']) {
    assert.equal(isUpscalerActive(active), true, `expected active for ${JSON.stringify(active)}`)
  }
  for (const inactive of ['off', 'OFF', ' off ', '', '   ', 'none', 'taa', 'unknown']) {
    assert.equal(isUpscalerActive(inactive), false, `expected inactive for ${JSON.stringify(inactive)}`)
  }
})

test('recommendedPreset mirrors pcsetup::recommended_preset_for', () => {
  // Non-positive, NaN, and sentinel values return null.
  for (const vramGb of [0, -0, -1, Number.NaN, Number.NEGATIVE_INFINITY]) {
    assert.equal(loadHelpers({ vramGb, resolution: '2560x1440', upscaler: 'off' }).recommendedPreset(), null)
    assert.equal(loadHelpers({ vramGb, resolution: 'default', upscaler: 'dlss' }).recommendedPreset(), null)
  }

  // < 7 GB always recommends Series S + 2 levels down.
  for (const vramGb of [0.1, 4, 6, 6.99]) {
    assert.deepEqual(
      loadHelpers({ vramGb, resolution: '1920x1080', upscaler: 'dlss' }).recommendedPreset(),
      { console: 'series-s', texture: '2 levels down' },
    )
    assert.deepEqual(
      loadHelpers({ vramGb, resolution: '2560x1440', upscaler: 'off' }).recommendedPreset(),
      { console: 'series-s', texture: '2 levels down' },
    )
  }

  // 7..11 GB: no warning at <= 1080p or with upscaling active.
  for (const vramGb of [7, 8, 10, 10.99]) {
    assert.equal(loadHelpers({ vramGb, resolution: '1280x720', upscaler: 'off' }).recommendedPreset(), null)
    assert.equal(loadHelpers({ vramGb, resolution: '1920x1080', upscaler: 'off' }).recommendedPreset(), null)
    assert.equal(loadHelpers({ vramGb, resolution: '2560x1440', upscaler: 'dlss' }).recommendedPreset(), null)
    assert.equal(loadHelpers({ vramGb, resolution: '2560x1440', upscaler: ' FSR ' }).recommendedPreset(), null)
    assert.equal(loadHelpers({ vramGb, resolution: '3840x2160', upscaler: 'XeSS' }).recommendedPreset(), null)
    assert.equal(loadHelpers({ vramGb, resolution: '2560x1440', upscaler: 'auto' }).recommendedPreset(), null)
    assert.equal(loadHelpers({ vramGb, resolution: '2560x1440', upscaler: 'default' }).recommendedPreset(), null)
    assert.equal(loadHelpers({ vramGb, resolution: 'default', upscaler: 'dlss' }).recommendedPreset(), null)
  }

  // 7..11 GB: Series S at 1440p+ or unknown resolution without upscaling.
  for (const vramGb of [7, 8, 10, 10.99]) {
    assert.deepEqual(
      loadHelpers({ vramGb, resolution: '1920x1081', upscaler: 'off' }).recommendedPreset(),
      { console: 'series-s', texture: 'default' },
    )
    assert.deepEqual(
      loadHelpers({ vramGb, resolution: '2560x1440', upscaler: 'off' }).recommendedPreset(),
      { console: 'series-s', texture: 'default' },
    )
    assert.deepEqual(
      loadHelpers({ vramGb, resolution: '3840x2160', upscaler: 'off' }).recommendedPreset(),
      { console: 'series-s', texture: 'default' },
    )
    assert.deepEqual(
      loadHelpers({ vramGb, resolution: 'default', upscaler: 'off' }).recommendedPreset(),
      { console: 'series-s', texture: 'default' },
    )
    assert.deepEqual(
      loadHelpers({ vramGb, resolution: 'default', upscaler: '' }).recommendedPreset(),
      { console: 'series-s', texture: 'default' },
    )
    assert.deepEqual(
      loadHelpers({ vramGb, resolution: '2560x1440', upscaler: 'unknown' }).recommendedPreset(),
      { console: 'series-s', texture: 'default' },
    )
  }

  // >= 11 GB: no restriction.
  for (const vramGb of [11, 12, 16, 24, Number.POSITIVE_INFINITY]) {
    assert.equal(loadHelpers({ vramGb, resolution: '3840x2160', upscaler: 'off' }).recommendedPreset(), null)
    assert.equal(loadHelpers({ vramGb, resolution: 'default', upscaler: 'off' }).recommendedPreset(), null)
  }
})
