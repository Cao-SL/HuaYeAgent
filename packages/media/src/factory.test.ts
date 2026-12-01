import type { ProviderConfig } from '@huaye/shared';
import { describe, expect, it } from 'vitest';
import {
  createImageGenerator,
  createVideoGenerator,
  defaultMediaModel,
  GeminiImageGenerator,
  GeminiVideoGenerator,
  listMediaModels,
  MEDIA_MODELS,
  MockImageGenerator,
  MockVideoGenerator,
  OpenAIImageGenerator,
  SoraVideoGenerator,
} from './index';

const cfg = (protocol: ProviderConfig['protocol']): ProviderConfig => ({
  id: `p-${protocol}`,
  name: protocol,
  protocol,
  apiKey: 'k',
  enabled: true,
});

describe('factory', () => {
  it('creates generators per protocol', () => {
    expect(createImageGenerator(cfg('openai'))).toBeInstanceOf(OpenAIImageGenerator);
    expect(createImageGenerator(cfg('gemini'))).toBeInstanceOf(GeminiImageGenerator);
    expect(createImageGenerator(cfg('mock'))).toBeInstanceOf(MockImageGenerator);
    expect(createImageGenerator(cfg('anthropic'))).toBeNull();
    expect(createVideoGenerator(cfg('openai'))).toBeInstanceOf(SoraVideoGenerator);
    expect(createVideoGenerator(cfg('gemini'))).toBeInstanceOf(GeminiVideoGenerator);
    expect(createVideoGenerator(cfg('mock'))).toBeInstanceOf(MockVideoGenerator);
    expect(createVideoGenerator(cfg('anthropic'))).toBeNull();
    expect(createImageGenerator(cfg('gemini'))!.providerId).toBe('p-gemini');
  });

  it('generators list their own models', () => {
    expect(createImageGenerator(cfg('openai'))!.listModels().map((m) => m.id)).toEqual(['gpt-image-1', 'dall-e-3']);
    expect(createVideoGenerator(cfg('openai'))!.listModels().map((m) => m.id)).toEqual(['sora-2', 'sora-2-pro']);
    expect(createVideoGenerator(cfg('gemini'))!.listModels().every((m) => m.kind === 'video')).toBe(true);
  });
});

describe('registry', () => {
  it('lists models per protocol and kind', () => {
    expect(listMediaModels('anthropic')).toEqual([]);
    expect(listMediaModels('gemini', 'image')[0]).toEqual({
      id: 'gemini-2.5-flash-image',
      displayName: 'Gemini 2.5 Flash Image',
      kind: 'image',
      supportsReference: true,
    });
    expect(listMediaModels('mock').map((m) => m.kind)).toEqual(['image', 'video']);
    expect(defaultMediaModel('openai', 'image')).toBe('gpt-image-1');
    expect(defaultMediaModel('gemini', 'video')).toBe('veo-3.0-generate-001');
  });

  it('has unique ids per protocol', () => {
    const keys = MEDIA_MODELS.map((m) => `${m.protocol}/${m.id}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
