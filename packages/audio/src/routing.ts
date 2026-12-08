/*
 * Live input routing (ADR-018) as a small Web Audio graph:
 *
 *   MediaStreamSource ─► ChannelSplitter(2) ─► ChannelMerger(2) ─► host AudioWorkletNode
 *
 * The splitter is explicit/discrete with 2 channels (Web Audio spec defaults for ChannelSplitterNode), so a
 * mono device stream arrives as channel 0 plus a silent channel 1 (a discrete up-mix fills with zeros). That
 * is why a mono device always feeds channel 0 to both pedal inputs, whatever was asked: input 2 would
 * otherwise be silence.
 *
 * Uses only the BaseAudioContext node factories so tests can pass a fake context.
 */
import type { LiveInputChoice } from './engine.ts';

export interface LiveRouting {
  /** Channels the device delivers (from the track settings), or null when unknown. */
  readonly channels: number | null;
  setInput(input: LiveInputChoice): void;
  disconnect(): void;
}

/** The device channel (splitter output) feeding each pedal input [In L, In R]. */
export function routeFor(input: LiveInputChoice, channels: number | null): [0 | 1, 0 | 1] {
  if (channels === 1) return [0, 0];
  if (input === 'stereo') return [0, 1];
  return input === 2 ? [1, 1] : [0, 0];
}

/** The parts of BaseAudioContext the routing needs. */
export interface RoutingContext {
  createChannelSplitter(outputs: number): AudioNode;
  createChannelMerger(inputs: number): AudioNode;
}

export function routeLiveInput(
  ctx: RoutingContext,
  source: AudioNode,
  destination: AudioNode,
  channelCount: number | undefined,
): LiveRouting {
  const channels = typeof channelCount === 'number' && channelCount > 0 ? channelCount : null;
  const splitter = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);
  source.connect(splitter);
  merger.connect(destination);
  let connected = false;
  return {
    channels,
    setInput(input) {
      if (connected) splitter.disconnect();
      const [l, r] = routeFor(input, channels);
      splitter.connect(merger, l, 0);
      splitter.connect(merger, r, 1);
      connected = true;
    },
    disconnect() {
      source.disconnect(splitter);
      splitter.disconnect();
      merger.disconnect();
      connected = false;
    },
  };
}
