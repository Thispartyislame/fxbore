/*
 * Default AudioWorklet entry module: registers the host processor with the passthrough emulator only.
 * Importing this file HAS A SIDE EFFECT (it registers `PROCESSOR_NAME`), so load it only with
 * `audioWorklet.addModule()`. Apps with their own emulator should write a one-line entry module that calls
 * `registerHostProcessor` from `@fxstudio/audio/register` instead (README.md).
 */
import { PASSTHROUGH_FACTORY } from './factories.ts';
import { registerHostProcessor } from './register.ts';

export { registerHostProcessor } from './register.ts';

registerHostProcessor([PASSTHROUGH_FACTORY]);
