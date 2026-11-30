import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decideRelease } from './decide'
import { applyProfileEnv } from './eas-json'
import { operateRelease } from './operate'
import {
	generateFingerprint,
	runCaptured,
	runInherited,
	runSilent
} from './run'

// The cli puts eas.json `env` into process.env after Bun started. Bun.spawn
// without an `env` option gives the child the environment Bun started with,
// so every child must get the current process.env explicitly.
const KEY = 'EXPO_RELEASE_TEST_PROFILE_VAR'
const VALUE = 'from-eas-json'

let dir = ''
let log = ''
const previousEasBin = process.env.EAS_BIN

// A fake eas-cli that records each subcommand with the variable it saw. The
// log path is baked in: a variable set at runtime is what is under test.
beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), 'expo-release-child-env-'))
	log = join(dir, 'calls.log')
	const eas = join(dir, 'eas')
	await writeFile(
		eas,
		[
			'#!/usr/bin/env bash',
			`echo "$1 \${${KEY}-unset}" >> '${log}'`,
			`if [ "$1" = fingerprint:generate ]; then echo "{\\"hash\\":\\"\${${KEY}-unset}\\"}"; fi`,
			`if [ "$1" = build:list ]; then echo '[]'; fi`,
			''
		].join('\n')
	)
	await chmod(eas, 0o755)
	process.env.EAS_BIN = eas
	expect(applyProfileEnv({ env: { [KEY]: VALUE } })).toEqual([KEY])
})

afterAll(async () => {
	delete process.env[KEY]
	if (previousEasBin === undefined) delete process.env.EAS_BIN
	else process.env.EAS_BIN = previousEasBin
	await rm(dir, { recursive: true, force: true })
})

async function calls(): Promise<string[]> {
	const text = await readFile(log, 'utf8').catch(() => '')
	return text.trim().split('\n').filter(Boolean)
}

const probe = ['sh', '-c', `printf %s "\${${KEY}-unset}"`]

describe('a variable from the eas.json profile reaches', () => {
	test('runCaptured, runSilent and runInherited children', async () => {
		expect(await runCaptured(probe)).toBe(VALUE)
		expect(await runSilent(probe)).toBe(VALUE)
		expect(await runInherited(probe)).toBe(VALUE)
	})

	test('eas fingerprint:generate in decide', async () => {
		expect(
			await generateFingerprint(
				{ platform: 'ios', profile: 'production' },
				runCaptured
			)
		).toBe(VALUE)
		const decision = await decideRelease({
			platform: 'ios',
			profile: 'production',
			impactPaths: ['apps/expo/'],
			ignoreExpoImpact: true
		})
		expect(decision.fingerprint).toBe(VALUE)
	})

	test('eas update and both hooks in operate', async () => {
		await rm(log, { force: true })
		const hook = (name: string) => `echo "${name} \${${KEY}-unset}" >> '${log}'`
		await operateRelease({
			profile: 'production',
			deployType: 'ota',
			operation: 'deploy',
			channel: 'production',
			environment: 'production',
			platform: 'ios',
			autoSubmit: false,
			fingerprint: 'abc',
			preUpdate: hook('pre-update'),
			postUpdate: hook('post-update')
		})
		expect(await calls()).toEqual([
			`pre-update ${VALUE}`,
			`update ${VALUE}`,
			`post-update ${VALUE}`
		])
	})

	test('eas build in operate', async () => {
		await rm(log, { force: true })
		await operateRelease({
			profile: 'production',
			deployType: 'native',
			operation: 'deploy',
			channel: 'production',
			platform: 'ios',
			autoSubmit: true
		})
		expect(await calls()).toEqual([`build ${VALUE}`])
	})
})
