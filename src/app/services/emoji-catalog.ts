import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { inject, Injectable, PLATFORM_ID, signal } from '@angular/core';
import {
  CATEGORIAS_EMOJIS,
  ORDEN_CATEGORIAS_EMOJIS,
} from '../data/emojis.data';

export interface EmojiCatalogItem {
  emoji: string;
  label: string;
  hexcode: string;
  group: number;
  order: number;
  skins: string[];
}

export interface EmojiCategoryGroup {
  nombre: string;
  emojis: EmojiCatalogItem[];
}

interface EmojibaseSkinRaw {
  emoji?: string;
  unicode?: string;
}

interface EmojibaseRawItem {
  emoji?: string;
  unicode?: string;
  label?: string;
  hexcode?: string;
  group?: number;
  order?: number;
  skins?: EmojibaseSkinRaw[];
}

interface CachedPayload {
  version: string;
  items: EmojiCatalogItem[];
}

const EMOJIBASE_VERSION = '16.0.3';
const CACHE_KEY = 'emojibase_es_16_0_3_v3';
const CDN_URLS = [
  `https://cdn.jsdelivr.net/npm/emojibase-data@${EMOJIBASE_VERSION}/es/data.json`,
  `https://unpkg.com/emojibase-data@${EMOJIBASE_VERSION}/es/data.json`,
];

const EMOJI_FONT_STACK =
  '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif';
const HALF_PROBE_WIDTH = 32;
const TOTAL_PROBE_WIDTH = 64;
const PROBE_HEIGHT = 28;
const PROBE_FONT_SIZE = 16;

const GROUP_TO_CATEGORY: Record<number, string> = {
  0: 'Emoticones y personas',
  1: 'Emoticones y personas',
  3: 'Animales y naturaleza',
  4: 'Comidas y bebidas',
  5: 'Viajes y lugares',
  6: 'Actividades',
  7: 'Objetos',
  8: 'Símbolos',
  9: 'Banderas',
};

const CATEGORY_TO_GROUP: Record<string, number> = {
  'Emoticones y personas': 0,
  'Animales y naturaleza': 3,
  'Comidas y bebidas': 4,
  'Viajes y lugares': 5,
  Actividades: 6,
  Objetos: 7,
  Símbolos: 8,
  Banderas: 9,
};

const SKIN_TONES = ['🏻', '🏼', '🏽', '🏾', '🏿'];
const SKIN_TONE_REGEX = /[\u{1F3FB}-\u{1F3FF}]/gu;

@Injectable({
  providedIn: 'root',
})
export class EmojiCatalog {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly doc = inject(DOCUMENT);

  readonly loading = signal<boolean>(false);
  readonly categorias = signal<EmojiCategoryGroup[]>([]);

  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private fe0fHealMap = new Map<string, string>();
  private supportCache = new Map<string, boolean>();
  private validSkinsCache = new Map<string, string[]>();

  // Canvas probe state (lazy-initialized once per browser session)
  private probeInitialized = false;
  private probeAvailable = false;
  private probeCtx: CanvasRenderingContext2D | null = null;
  private baseWidth = 0;
  private flagBaseWidth = 0;
  private canCheckColor = false;
  private tofuPixelsA: Uint8ClampedArray | null = null;
  private tofuPixelsB: Uint8ClampedArray | null = null;

  ensureLoaded(): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) {
      return Promise.resolve();
    }
    if (this.loaded) {
      return Promise.resolve();
    }
    if (this.loadPromise) {
      return this.loadPromise;
    }

    this.loadPromise = this.cargarCatalogo().finally(() => {
      this.loadPromise = null;
    });
    return this.loadPromise;
  }

  isEmojiSupported(emoji: string, isFlag = false, isSymbol = false): boolean {
    if (!emoji) return false;
    if (!isPlatformBrowser(this.platformId)) return true;

    const cacheKey = `${isFlag ? 'F:' : isSymbol ? 'S:' : ''}${emoji}`;
    const cached = this.supportCache.get(cacheKey);
    if (cached !== undefined) return cached;

    this.initProbe();
    if (!this.probeAvailable || !this.probeCtx) {
      this.supportCache.set(cacheKey, true);
      return true;
    }

    const supported = this.checkEmojiOnCanvas(emoji, isFlag, isSymbol);
    this.supportCache.set(cacheKey, supported);
    return supported;
  }

  getValidSkins(entry: EmojiCatalogItem): string[] {
    if (!entry.skins.length) return [];
    const cacheKey = entry.hexcode || entry.emoji;
    const cached = this.validSkinsCache.get(cacheKey);
    if (cached) return cached;

    const isFlag = entry.group === 9;
    const valid = entry.skins.filter((skin) => this.isEmojiSupported(skin, isFlag, false));
    this.validSkinsCache.set(cacheKey, valid);
    return valid;
  }

  normalizarEmojiGuardado(emoji: string): string {
    if (!emoji) return emoji;
    const stripped = emoji.replace(/\uFE0F/g, '');
    return this.fe0fHealMap.get(stripped) || emoji;
  }

  private async cargarCatalogo(): Promise<void> {
    this.loading.set(true);
    try {
      let rawItems = this.leerCacheLocal();

      if (!rawItems) {
        rawItems = await this.fetchDesdeCdn();
        if (rawItems) {
          this.guardarCacheLocal(rawItems);
        }
      }

      if (!rawItems || rawItems.length === 0) {
        rawItems = this.construirFallbackLocal();
      }

      this.procesarYPublicar(rawItems);
      this.loaded = true;
    } finally {
      this.loading.set(false);
    }
  }

  private leerCacheLocal(): EmojiCatalogItem[] | null {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as CachedPayload;
      if (
        parsed &&
        parsed.version === EMOJIBASE_VERSION &&
        Array.isArray(parsed.items) &&
        parsed.items.length > 100
      ) {
        return parsed.items;
      }
    } catch {
      // ignorar cache inválido
    }
    return null;
  }

  private guardarCacheLocal(items: EmojiCatalogItem[]): void {
    try {
      const payload: CachedPayload = {
        version: EMOJIBASE_VERSION,
        items,
      };
      localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
    } catch {
      // ignorar si localStorage está lleno o bloqueado
    }
  }

  private async fetchDesdeCdn(): Promise<EmojiCatalogItem[] | null> {
    for (const url of CDN_URLS) {
      try {
        const res = await fetch(url, { cache: 'force-cache' });
        if (!res.ok) continue;
        const data = (await res.json()) as EmojibaseRawItem[];
        if (!Array.isArray(data)) continue;

        const slim: EmojiCatalogItem[] = [];
        for (const item of data) {
          const emoji = item.emoji || item.unicode;
          if (!emoji) continue;
          if (item.group === undefined || GROUP_TO_CATEGORY[item.group] === undefined) {
            continue;
          }
          const skins = Array.isArray(item.skins)
            ? item.skins
                .map((s) => s.emoji || s.unicode || '')
                .filter((s) => s.length > 0)
            : [];

          slim.push({
            emoji,
            label: item.label || '',
            hexcode: item.hexcode || '',
            group: item.group,
            order: typeof item.order === 'number' ? item.order : slim.length,
            skins,
          });
        }

        if (slim.length > 0) {
          return slim;
        }
      } catch {
        // intentar siguiente CDN
      }
    }
    return null;
  }

  private construirFallbackLocal(): EmojiCatalogItem[] {
    const items: EmojiCatalogItem[] = [];
    let orderCounter = 0;

    ORDEN_CATEGORIAS_EMOJIS.forEach((cat) => {
      const group = CATEGORY_TO_GROUP[cat] ?? 0;
      Object.keys(CATEGORIAS_EMOJIS).forEach((key) => {
        if (!key.startsWith(cat)) return;
        for (const entry of CATEGORIAS_EMOJIS[key]) {
          if (Array.isArray(entry)) {
            const base = entry[0];
            if (!base) continue;
            items.push({
              emoji: base,
              label: '',
              hexcode: '',
              group,
              order: orderCounter++,
              skins: entry.slice(1),
            });
          } else {
            const skins =
              cat === 'Emoticones y personas' && this.esFallbackConTonos(key, entry)
                ? this.generarTonosFallback(entry)
                : [];
            items.push({
              emoji: entry,
              label: '',
              hexcode: '',
              group,
              order: orderCounter++,
              skins,
            });
          }
        }
      });
    });

    return items;
  }

  private esFallbackConTonos(key: string, emoji: string): boolean {
    if (key === 'Emoticones y personas3' || key === 'Emoticones y personas5') return false;
    if (key === 'Emoticones y personas7' || key === 'Emoticones y personas9') return false;
    if (key === 'Emoticones y personas10' || key === 'Emoticones y personas12') return false;
    return !emoji.includes('\u200D') || /^[\u{1F466}-\u{1F469}\u{1F9D1}]/u.test(emoji);
  }

  private generarTonosFallback(emoji: string): string[] {
    const clean = emoji.replace(SKIN_TONE_REGEX, '');
    return SKIN_TONES.map((tone) => {
      if (clean.includes('\u200D')) {
        return clean
          .split('\u200D')
          .map((part, idx) => {
            if (idx !== 0) return part;
            const chars = Array.from(part).filter((c) => c !== '\uFE0F');
            return chars[0] + tone + chars.slice(1).join('');
          })
          .join('\u200D');
      }
      const chars = Array.from(clean).filter((c) => c !== '\uFE0F');
      return chars[0] + tone + chars.slice(1).join('');
    });
  }

  private procesarYPublicar(rawItems: EmojiCatalogItem[]): void {
    const healMap = new Map<string, string>();
    const grouped = new Map<string, EmojiCatalogItem[]>();
    ORDEN_CATEGORIAS_EMOJIS.forEach((c) => grouped.set(c, []));

    const sorted = [...rawItems].sort((a, b) => a.order - b.order);

    for (const item of sorted) {
      const catName = GROUP_TO_CATEGORY[item.group];
      if (!catName) continue;

      const isFlag = item.group === 9;
      const isSymbol = item.group === 8;
      if (!this.isEmojiSupported(item.emoji, isFlag, isSymbol)) {
        continue;
      }

      const strippedBase = item.emoji.replace(/\uFE0F/g, '');
      if (strippedBase !== item.emoji && !healMap.has(strippedBase)) {
        healMap.set(strippedBase, item.emoji);
      }
      for (const skin of item.skins) {
        const strippedSkin = skin.replace(/\uFE0F/g, '');
        if (strippedSkin !== skin && !healMap.has(strippedSkin)) {
          healMap.set(strippedSkin, skin);
        }
      }

      grouped.get(catName)?.push(item);
    }

    this.fe0fHealMap = healMap;

    const result: EmojiCategoryGroup[] = [];
    for (const nombre of ORDEN_CATEGORIAS_EMOJIS) {
      const emojis = grouped.get(nombre) || [];
      if (emojis.length > 0) {
        result.push({ nombre, emojis });
      }
    }

    this.categorias.set(result);
  }

  private initProbe(): void {
    if (this.probeInitialized) return;
    this.probeInitialized = true;

    try {
      const canvas = this.doc.createElement('canvas');
      canvas.width = TOTAL_PROBE_WIDTH;
      canvas.height = PROBE_HEIGHT;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      ctx.font = `${PROBE_FONT_SIZE}px ${EMOJI_FONT_STACK}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';

      const baseWidth = ctx.measureText('😀').width;
      if (!baseWidth || baseWidth <= 0) return;

      this.probeCtx = ctx;
      this.baseWidth = baseWidth;
      this.flagBaseWidth = ctx.measureText('🏁').width || baseWidth;

      // Detect if the platform renders native color emojis (which ignore fillStyle)
      ctx.clearRect(0, 0, TOTAL_PROBE_WIDTH, PROBE_HEIGHT);
      ctx.fillStyle = '#ff0000';
      ctx.fillText('😀', 0, 0);
      ctx.fillStyle = '#0000ff';
      ctx.fillText('😀', HALF_PROBE_WIDTH, 0);
      const testData = ctx.getImageData(0, 0, TOTAL_PROBE_WIDTH, PROBE_HEIGHT).data;

      let colorDiff = 0;
      let checkedPixels = 0;
      for (let y = 0; y < PROBE_HEIGHT; y++) {
        for (let x = 0; x < HALF_PROBE_WIDTH; x++) {
          const l = (y * TOTAL_PROBE_WIDTH + x) * 4;
          if (testData[l + 3] > 25) {
            const r = (y * TOTAL_PROBE_WIDTH + (x + HALF_PROBE_WIDTH)) * 4;
            if (testData[r + 3] > 25) {
              colorDiff +=
                Math.abs(testData[l] - testData[r]) +
                Math.abs(testData[l + 2] - testData[r + 2]);
              checkedPixels++;
            }
          }
        }
      }

      this.canCheckColor = checkedPixels > 0 && colorDiff / checkedPixels < 20;

      this.tofuPixelsA = this.getLeftPixels('\u{10FFFE}');
      this.tofuPixelsB = this.getLeftPixels('\u{FFFF}');
      this.probeAvailable = true;
    } catch {
      this.probeAvailable = false;
    }
  }

  private getLeftPixels(char: string): Uint8ClampedArray | null {
    const ctx = this.probeCtx;
    if (!ctx) return null;
    ctx.clearRect(0, 0, TOTAL_PROBE_WIDTH, PROBE_HEIGHT);
    ctx.fillStyle = '#ff0000';
    ctx.fillText(char, 0, 0);
    return ctx.getImageData(0, 0, HALF_PROBE_WIDTH, PROBE_HEIGHT).data;
  }

  private sameLeftPixels(fullData: Uint8ClampedArray, targetHalf: Uint8ClampedArray): boolean {
    let matches = 0;
    let totalTarget = 0;
    for (let y = 0; y < PROBE_HEIGHT; y++) {
      for (let x = 0; x < HALF_PROBE_WIDTH; x++) {
        const fullIdx = (y * TOTAL_PROBE_WIDTH + x) * 4;
        const halfIdx = (y * HALF_PROBE_WIDTH + x) * 4;
        const targetA = targetHalf[halfIdx + 3];
        const fullA = fullData[fullIdx + 3];

        if (targetA > 20 || fullA > 20) {
          totalTarget++;
          if (Math.abs(targetA - fullA) < 30) {
            matches++;
          }
        }
      }
    }
    return totalTarget > 10 && matches / totalTarget > 0.9;
  }

  private checkEmojiOnCanvas(emoji: string, isFlag: boolean, isSymbol: boolean): boolean {
    const ctx = this.probeCtx;
    if (!ctx) return true;

    // 1. Advance width check
    const width = ctx.measureText(emoji).width;
    const maxAllowedWidth = isFlag
      ? Math.max(this.flagBaseWidth, this.baseWidth) * 1.38
      : this.baseWidth * 1.30;

    if (!width || width <= 0 || width > maxAllowedWidth) {
      return false;
    }

    // 2. Dual draw: left half in red (#ff0000), right half in blue (#0000ff)
    ctx.clearRect(0, 0, TOTAL_PROBE_WIDTH, PROBE_HEIGHT);

    ctx.fillStyle = '#ff0000';
    ctx.fillText(emoji, 0, 0);

    ctx.fillStyle = '#0000ff';
    ctx.fillText(emoji, HALF_PROBE_WIDTH, 0);

    const imgData = ctx.getImageData(0, 0, TOTAL_PROBE_WIDTH, PROBE_HEIGHT).data;

    // 3. Count visible pixels in left half
    let opaqueCount = 0;
    for (let y = 0; y < PROBE_HEIGHT; y++) {
      for (let x = 0; x < HALF_PROBE_WIDTH; x++) {
        const idx = (y * TOTAL_PROBE_WIDTH + x) * 4;
        if (imgData[idx + 3] > 20) {
          opaqueCount++;
        }
      }
    }

    if (opaqueCount < 6) {
      return false;
    }

    // 4. Color immutability check
    // In native color emoji fonts, color emojis completely ignore canvas fillStyle.
    // Tofu boxes and missing glyph fallbacks are monochrome and get colored by fillStyle (red on left, blue on right).
    // All ZWJ sequences, skin variants, faces, people, animals, food, activities, objects MUST be color emojis.
    const isColorEmoji =
      !isSymbol ||
      emoji.includes('\u200D') ||
      /[\u{1F300}-\u{1FAFF}]/u.test(emoji) ||
      /[\u{2764}\u{2763}\u{2665}]/u.test(emoji);
    const mustCheckColor = this.canCheckColor && isColorEmoji;

    if (mustCheckColor) {
      let tintedPixels = 0;
      let totalChecked = 0;

      for (let y = 0; y < PROBE_HEIGHT; y++) {
        for (let x = 0; x < HALF_PROBE_WIDTH; x++) {
          const leftIdx = (y * TOTAL_PROBE_WIDTH + x) * 4;
          if (imgData[leftIdx + 3] > 25) {
            const rightIdx = (y * TOTAL_PROBE_WIDTH + (x + HALF_PROBE_WIDTH)) * 4;
            if (imgData[rightIdx + 3] > 25) {
              totalChecked++;
              const diffR = Math.abs(imgData[leftIdx] - imgData[rightIdx]);
              const diffB = Math.abs(imgData[leftIdx + 2] - imgData[rightIdx + 2]);
              // If the glyph was tinted by fillStyle (red vs blue), count as tinted
              if (diffR > 35 || diffB > 35) {
                tintedPixels++;
              }
            } else {
              tintedPixels++;
              totalChecked++;
            }
          }
        }
      }

      // If more than 8% of visible pixels are tinted by the fillStyle, it's a monochrome fallback / tofu box
      if (totalChecked > 8 && tintedPixels / totalChecked > 0.08) {
        return false;
      }
    }

    // 5. Compare with tofu fingerprint if available
    if (this.tofuPixelsA && this.sameLeftPixels(imgData, this.tofuPixelsA)) {
      return false;
    }
    if (this.tofuPixelsB && this.sameLeftPixels(imgData, this.tofuPixelsB)) {
      return false;
    }

    return true;
  }
}
