/*
 * AudioWorklet entry of the client player: the same host processor (packages/audio) and the same emulator
 * (packages/fxcore-core) as the desktop app's simulator (apps/desktop/src/audio/worklet.ts), under the same
 * factory id. The build bundles this file into one string that the page loads from a data: URL (ADR-027).
 */
import { registerHostProcessor } from '@fxstudio/audio/register';
import { createEmulator } from '@fxstudio/fxcore-core';
import { PLAYER_FACTORY_ID } from './ids.ts';

registerHostProcessor([{ id: PLAYER_FACTORY_ID, create: (sampleRate) => createEmulator(sampleRate) }]);
