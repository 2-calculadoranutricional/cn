import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { inject, Injectable, PLATFORM_ID, signal } from '@angular/core';

export interface EmojiCatalogItem {
  emoji: string;
  label: string;
  hexcode: string;
  group: number;
  subgroup: number;
  order: number;
  skins: string[];
}

export interface EmojiCategoryGroup {
  group: number;
  groupName: string;
  subgroup: number;
  subgroupKey: string;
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
  subgroup?: number;
  order?: number;
  skins?: EmojibaseSkinRaw[];
}

interface EmojibaseMessageEntry {
  key?: string;
  message?: string;
  order?: number;
}

interface EmojibaseMessagesRaw {
  groups?: EmojibaseMessageEntry[];
  subgroups?: EmojibaseMessageEntry[];
}

interface CatalogPayload {
  items: EmojiCatalogItem[];
  groups: Record<number, string>;
  subgroups: Record<number, string>;
  subgroupKeys: Record<number, string>;
}

interface CachedPayload extends CatalogPayload {
  version: string;
}

const EMOJIBASE_VERSION = '18.0.0';
const CACHE_KEY = 'emojibase_es_18_0_0_local_v1';
const LOCAL_ES_BASE = '/assets/emojibase/es';

/**
 * Orden de subcategorías Unicode (claves oficiales de Emojibase).
 * Reordena este arreglo para cambiar el orden en el selector de emojis.
 * Cualquier subcategoría nueva que no figure aquí se agregará al final.
 */
export const ORDEN_SUBCATEGORIAS: string[] = [
  // Emoticonos y emociones (grupo 0)
  'face-smiling',
  'face-affection',
  'face-tongue',
  'face-hand',
  'face-neutral-skeptical',
  'face-sleepy',
  'face-unwell',
  'face-hat-glasses',
  'face-concerned',
  'face-negative',
  'face-costume',
  'cat-face',
  'monkey-face',
  'heart',
  'emotion',

  // Personas y cuerpo (grupo 1)
  'hand-fingers-open',
  'hand-fingers-partial',
  'hand-single-finger',
  'hand-fingers-closed',
  'hands',
  'hand-prop',
  'body-parts',
  'person',
  'person-gesture',
  'person-role',
  'person-fantasy',
  'person-activity',
  'person-sport',
  'person-resting',
  'couple',
  'family',
  'person-symbol',

  // Animales y naturaleza (grupo 3)
  'animal-mammal',
  'animal-bird',
  'animal-amphibian',
  'animal-reptile',
  'animal-marine',
  'animal-bug',
  'plant-flower',
  'plant-other',

  // Comida y bebida (grupo 4)
  'food-fruit',
  'food-vegetable',
  'food-prepared',
  'food-asian',
  'food-sweet',
  'drink',
  'dishware',

  // Viajes y lugares (grupo 5)
  'place-map',
  'place-geographic',
  'place-building',
  'place-religious',
  'place-other',
  'transport-ground',
  'transport-water',
  'transport-air',
  'hotel',
  'time',
  'sky-weather',

  // Actividades (grupo 6)
  'event',
  'award-medal',
  'sport',
  'game',
  'arts-crafts',

  // Objetos (grupo 7)
  'clothing',
  'sound',
  'music',
  'musical-instrument',
  'phone',
  'computer',
  'light-video',
  'book-paper',
  'money',
  'mail',
  'writing',
  'office',
  'lock',
  'tool',
  'science',
  'medical',
  'household',
  'other-object',

  // Símbolos (grupo 8)
  'transport-sign',
  'warning',
  'arrow',
  'religion',
  'zodiac',
  'av-symbol',
  'gender',
  'math',
  'punctuation',
  'currency',
  'other-symbol',
  'keycap',
  'alphanum',
  'geometric',

  // Banderas (grupo 9)
  'flag',
  'country-flag',
  'subdivision-flag',
];

const EMOJI_FONT_STACK =
  '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif';
const HALF_PROBE_WIDTH = 32;
const TOTAL_PROBE_WIDTH = 64;
const PROBE_HEIGHT = 28;
const PROBE_FONT_SIZE = 16;

function capitalizar(texto: string): string {
  const limpio = texto.trim();
  if (!limpio) return '';
  return limpio.charAt(0).toUpperCase() + limpio.slice(1);
}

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

  getFoodEmojis(): string[] {
    const result: string[] = [];
    for (const cat of this.categorias()) {
      // Grupo 4 (Comida y bebida), excluyendo vajilla (subgroup 48)
      if (cat.group === 4 && cat.subgroup !== 48) {
        for (const item of cat.emojis) {
          result.push(item.emoji);
        }
      }
    }
    return result;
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
      let payload = this.leerCacheLocal();

      if (!payload) {
        payload = await this.fetchDesdeAssetsLocales();
        if (payload && payload.items.length > 0) {
          this.guardarCacheLocal(payload);
        }
      }

      if (!payload || payload.items.length === 0) {
        this.categorias.set([]);
        return;
      }

      this.procesarYPublicar(payload);
      this.loaded = true;
    } finally {
      this.loading.set(false);
    }
  }

  private leerCacheLocal(): CatalogPayload | null {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as CachedPayload;
      if (
        parsed &&
        parsed.version === EMOJIBASE_VERSION &&
        Array.isArray(parsed.items) &&
        parsed.items.length > 100 &&
        parsed.groups &&
        parsed.subgroups &&
        parsed.subgroupKeys
      ) {
        return {
          items: parsed.items,
          groups: parsed.groups,
          subgroups: parsed.subgroups,
          subgroupKeys: parsed.subgroupKeys,
        };
      }
    } catch {
      // ignorar cache inválido
    }
    return null;
  }

  private guardarCacheLocal(payload: CatalogPayload): void {
    try {
      const cached: CachedPayload = {
        version: EMOJIBASE_VERSION,
        ...payload,
      };
      localStorage.setItem(CACHE_KEY, JSON.stringify(cached));
    } catch {
      // ignorar si localStorage está lleno o bloqueado
    }
  }

  private async fetchDesdeAssetsLocales(): Promise<CatalogPayload | null> {
    try {
      const [dataRes, msgRes] = await Promise.all([
        fetch(`${LOCAL_ES_BASE}/data.json`, { cache: 'force-cache' }),
        fetch(`${LOCAL_ES_BASE}/messages.json`, { cache: 'force-cache' }),
      ]);

      if (!dataRes.ok || !msgRes.ok) return null;

      const [data, messages] = (await Promise.all([
        dataRes.json(),
        msgRes.json(),
      ])) as [EmojibaseRawItem[], EmojibaseMessagesRaw];

      if (!Array.isArray(data) || !messages) return null;

      const groups: Record<number, string> = {};
      if (Array.isArray(messages.groups)) {
        for (const g of messages.groups) {
          if (typeof g.order === 'number' && g.message) {
            groups[g.order] = capitalizar(g.message);
          }
        }
      }

      const subgroups: Record<number, string> = {};
      const subgroupKeys: Record<number, string> = {};
      if (Array.isArray(messages.subgroups)) {
        for (const sg of messages.subgroups) {
          if (typeof sg.order === 'number') {
            if (sg.message) subgroups[sg.order] = capitalizar(sg.message);
            if (sg.key) subgroupKeys[sg.order] = sg.key;
          }
        }
      }

      const slim: EmojiCatalogItem[] = [];
      for (const item of data) {
        const emoji = item.emoji || item.unicode;
        if (!emoji) continue;
        // Excluir grupo 2 (componentes de tono de piel / cabello) e ítems sin subgrupo
        if (
          typeof item.group !== 'number' ||
          item.group === 2 ||
          typeof item.subgroup !== 'number'
        ) {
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
          subgroup: item.subgroup,
          order: typeof item.order === 'number' ? item.order : slim.length,
          skins,
        });
      }

      if (slim.length > 0) {
        return { items: slim, groups, subgroups, subgroupKeys };
      }
    } catch {
      // error al cargar los JSON locales
    }
    return null;
  }

  private procesarYPublicar(payload: CatalogPayload): void {
    const healMap = new Map<string, string>();
    const groupedBySubgroup = new Map<
      string,
      {
        group: number;
        subgroup: number;
        subgroupKey: string;
        nombre: string;
        emojis: EmojiCatalogItem[];
      }
    >();

    const sorted = [...payload.items].sort((a, b) => a.order - b.order);

    for (const item of sorted) {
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

      const baseSubgroupKey = payload.subgroupKeys[item.subgroup] || '';
      const esPareja =
        baseSubgroupKey === 'family' &&
        !item.label.trim().toLowerCase().startsWith('familia');
      const esSombreroOGafas =
        baseSubgroupKey === 'face-hat' || baseSubgroupKey === 'face-glasses';

      const subgroupKey = esPareja
        ? 'couple'
        : esSombreroOGafas
          ? 'face-hat-glasses'
          : baseSubgroupKey;
      const bucketId = subgroupKey || `sg_${item.subgroup}`;

      let bucket = groupedBySubgroup.get(bucketId);
      if (!bucket) {
        const nombre = esPareja
          ? 'Parejas'
          : esSombreroOGafas
            ? 'Con sombrero y con gafas'
            : payload.subgroups[item.subgroup] || `Subcategoría ${item.subgroup}`;
        bucket = {
          group: item.group,
          subgroup: item.subgroup,
          subgroupKey,
          nombre,
          emojis: [],
        };
        groupedBySubgroup.set(bucketId, bucket);
      }
      bucket.emojis.push(item);
    }

    this.fe0fHealMap = healMap;

    const orderIndex = new Map<string, number>();
    ORDEN_SUBCATEGORIAS.forEach((key, idx) => orderIndex.set(key, idx));

    const result: EmojiCategoryGroup[] = [];
    for (const bucket of groupedBySubgroup.values()) {
      // En 'person-symbol', ocultar siempre 👪 (1F46A) para evitar duplicado con Familia / 🧑‍🧑‍🧒
      const emojis =
        bucket.subgroupKey === 'person-symbol'
          ? bucket.emojis.filter((e) => e.hexcode !== '1F46A')
          : bucket.emojis;
      if (emojis.length === 0) continue;
      const groupName = payload.groups[bucket.group] || `Grupo ${bucket.group}`;
      result.push({
        group: bucket.group,
        groupName,
        subgroup: bucket.subgroup,
        subgroupKey: bucket.subgroupKey,
        nombre: bucket.nombre,
        emojis,
      });
    }

    result.sort((a, b) => {
      const idxA = orderIndex.get(a.subgroupKey);
      const idxB = orderIndex.get(b.subgroupKey);
      if (idxA !== undefined && idxB !== undefined) return idxA - idxB;
      if (idxA !== undefined) return -1;
      if (idxB !== undefined) return 1;
      return a.subgroup - b.subgroup;
    });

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
