import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  PLATFORM_ID,
  viewChild,
} from '@angular/core';
import { EmojiCatalog, EmojiCatalogItem } from '../../services/emoji-catalog';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-emoji-picker',
  template: `
    <div
      #listaEmojis
      id="lista-emojis"
      style="display:flex; justify-content:center; flex-wrap:wrap; margin-top:1rem;"
    ></div>
  `,
})
export class EmojiPicker {
  private readonly doc = inject(DOCUMENT);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly destroyRef = inject(DestroyRef);
  private readonly catalog = inject(EmojiCatalog);

  readonly activo = input.required<boolean>();
  readonly emojiSeleccionado = output<string>();

  private readonly listaRef = viewChild<ElementRef<HTMLDivElement>>('listaEmojis');

  private tonePickerEl: HTMLDivElement | null = null;
  private tonePickerOpenTarget: HTMLElement | null = null;
  private outsideHandler: ((ev: PointerEvent) => void) | null = null;
  private escapeHandler: ((ev: KeyboardEvent) => void) | null = null;

  private emojiActivo: HTMLSpanElement | null = null;
  private touchStartX = 0;
  private touchStartY = 0;
  private haMovido = false;
  private longPressTriggered = false;
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;
  private renderTimer: ReturnType<typeof setTimeout> | null = null;
  private spanTimers = new WeakMap<HTMLSpanElement, ReturnType<typeof setTimeout>>();

  private docClickEffectHandler = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('.fila-emoji span')) return;
    this.quitarEfectoEmojis();
  };

  private docScrollEffectHandler = () => {
    this.quitarEfectoEmojis();
  };

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      this.doc.addEventListener('click', this.docClickEffectHandler);
      this.doc.addEventListener('scroll', this.docScrollEffectHandler, { passive: true });
      this.doc.addEventListener('touchmove', this.docScrollEffectHandler, { passive: true });
    }

    effect(() => {
      const isActivo = this.activo();
      if (!isPlatformBrowser(this.platformId)) return;

      if (isActivo) {
        if (this.renderTimer !== null) clearTimeout(this.renderTimer);
        this.renderTimer = setTimeout(() => {
          void this.cargarYRenderizar();
        }, 0);
      } else {
        if (this.renderTimer !== null) {
          clearTimeout(this.renderTimer);
          this.renderTimer = null;
        }
        const lista = this.listaRef()?.nativeElement;
        if (lista) lista.innerHTML = '';
        this.cerrarTonePicker();
        this.quitarEfectoEmojis();
      }
    });

    this.destroyRef.onDestroy(() => {
      if (this.renderTimer !== null) clearTimeout(this.renderTimer);
      if (this.longPressTimer !== null) clearTimeout(this.longPressTimer);
      this.cerrarTonePicker();
      if (this.tonePickerEl) {
        this.tonePickerEl.remove();
        this.tonePickerEl = null;
      }
      if (isPlatformBrowser(this.platformId)) {
        this.doc.removeEventListener('click', this.docClickEffectHandler);
        this.doc.removeEventListener('scroll', this.docScrollEffectHandler);
        this.doc.removeEventListener('touchmove', this.docScrollEffectHandler);
        if (this.escapeHandler) {
          window.removeEventListener('keydown', this.escapeHandler);
        }
      }
    });
  }

  private async cargarYRenderizar(): Promise<void> {
    const lista = this.listaRef()?.nativeElement;
    if (!lista) return;

    if (this.catalog.categorias().length === 0) {
      lista.innerHTML = '';
      const cargando = this.doc.createElement('p');
      cargando.textContent = 'Cargando emojis...';
      cargando.style.fontSize = '0.9rem';
      cargando.style.color = '#666';
      cargando.style.margin = '1rem 0';
      lista.appendChild(cargando);
    }

    await this.catalog.ensureLoaded();
    if (!this.activo()) return;

    this.renderizarEmojis();
  }

  private renderizarEmojis(): void {
    const lista = this.listaRef()?.nativeElement;
    if (!lista) return;
    lista.innerHTML = '';

    const categorias = this.catalog.categorias();
    if (!categorias.length) {
      const vacio = this.doc.createElement('p');
      vacio.textContent = 'No se pudieron cargar los emojis.';
      vacio.style.fontSize = '0.9rem';
      vacio.style.color = '#666';
      lista.appendChild(vacio);
      return;
    }

    let grupoActual: number | null = null;

    categorias.forEach(({ group, groupName, nombre, emojis }) => {
      if (!emojis.length) return;

      if (group !== grupoActual) {
        grupoActual = group;
        const grupoTitulo = this.doc.createElement('p');
        grupoTitulo.textContent = groupName;
        grupoTitulo.style.fontWeight = 'bold';
        grupoTitulo.style.margin = '0.75rem 0 0.25rem';
        grupoTitulo.style.padding = '0';
        grupoTitulo.style.fontSize = '1.05rem';
        grupoTitulo.style.width = '100%';
        grupoTitulo.style.textAlign = 'center';
        lista.appendChild(grupoTitulo);
      }

      const titulo = this.doc.createElement('p');
      titulo.textContent = nombre;
      titulo.style.fontWeight = '600';
      titulo.style.margin = '0rem';
      titulo.style.padding = '0';
      titulo.style.fontSize = '0.85rem';
      titulo.style.color = '#555';
      titulo.style.width = '100%';
      titulo.style.textAlign = 'center';
      lista.appendChild(titulo);

      const fila = this.doc.createElement('div');
      fila.className = 'fila-emoji';
      fila.style.height = '65px';
      fila.style.width = '100%';
      fila.style.display = 'flex';
      fila.style.marginBottom = '1rem';
      fila.style.padding = '0';
      fila.style.alignItems = 'center';
      fila.style.overflowX = 'auto';
      fila.style.overflowY = 'hidden';
      fila.style.setProperty('-ms-overflow-style', 'none');
      fila.style.setProperty('scrollbar-width', 'none');

      let renderizados = Math.min(emojis.length, 30);

      emojis.slice(0, 30).forEach((entry) => {
        fila.appendChild(this.crearSpanEmoji(entry));
      });

      const onScroll = () => {
        if (renderizados < emojis.length) {
          const frag = this.doc.createDocumentFragment();
          emojis.slice(renderizados).forEach((entry) => {
            frag.appendChild(this.crearSpanEmoji(entry));
          });
          fila.appendChild(frag);
          renderizados = emojis.length;
        }
      };

      fila.addEventListener('scroll', onScroll, { once: true });
      lista.appendChild(fila);
    });
  }

  private crearSpanEmoji(entry: EmojiCatalogItem): HTMLSpanElement {
    const span = this.doc.createElement('span');
    const textNode = this.doc.createTextNode(entry.emoji);
    span.appendChild(textNode);
    span.dataset['emoji'] = entry.emoji;

    span.style.fontSize = '3rem';
    span.style.userSelect = 'none';
    span.tabIndex = 0;
    span.setAttribute('role', 'button');
    span.setAttribute('aria-label', entry.label || `Emoji ${entry.emoji}`);
    if (entry.label) {
      span.title = entry.label;
    }
    span.style.position = 'relative';
    span.style.transition = 'transform 0.15s ease, filter 0.15s ease';

    const validSkins = entry.skins.length > 0 ? this.catalog.getValidSkins(entry) : [];
    const permitePicker = validSkins.length > 0;

    if (permitePicker) {
      span.appendChild(this.crearTriangulo());
    }

    span.addEventListener('click', () => {
      if (this.longPressTriggered) {
        this.longPressTriggered = false;
        return;
      }
      const seleccionado = span.dataset['emoji'] || entry.emoji;
      if (this.catalog.isEmojiSupported(seleccionado)) {
        this.emojiSeleccionado.emit(seleccionado);
      }
      this.cerrarTonePicker();
    });

    const abrirPicker = () => {
      if (permitePicker) {
        this.mostrarTonePicker(entry, validSkins, span, textNode);
      }
    };

    span.addEventListener('contextmenu', (ev) => {
      if (!permitePicker) return;
      ev.preventDefault();
      abrirPicker();
    });

    span.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'touch') {
        this.haMovido = false;
        this.longPressTriggered = false;
        if (permitePicker) {
          const timer = setTimeout(() => {
            if (!this.haMovido) {
              this.longPressTriggered = true;
              abrirPicker();
            }
          }, 450);
          this.spanTimers.set(span, timer);
        }
      }
    });

    const clearSpanTimer = () => {
      const t = this.spanTimers.get(span);
      if (t !== undefined) {
        clearTimeout(t);
        this.spanTimers.delete(span);
      }
    };

    span.addEventListener('pointerup', clearSpanTimer);
    span.addEventListener('pointercancel', clearSpanTimer);
    span.addEventListener('pointerleave', clearSpanTimer);

    span.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        if (permitePicker) {
          abrirPicker();
        } else {
          const seleccionado = span.dataset['emoji'] || entry.emoji;
          if (this.catalog.isEmojiSupported(seleccionado)) {
            this.emojiSeleccionado.emit(seleccionado);
          }
        }
      }
    });

    span.addEventListener(
      'touchstart',
      (ev) => {
        const t = ev.touches[0];
        this.touchStartX = t.clientX;
        this.touchStartY = t.clientY;
        this.haMovido = false;
        this.longPressTriggered = false;

        this.longPressTimer = setTimeout(() => {
          if (!this.haMovido) this.aplicarEfectoEmoji(span);
        }, 150);
      },
      { passive: true },
    );

    span.addEventListener(
      'touchmove',
      (ev) => {
        const t = ev.touches[0];
        const dx = Math.abs(t.clientX - this.touchStartX);
        const dy = Math.abs(t.clientY - this.touchStartY);
        if (dx > 10 || dy > 10) {
          this.haMovido = true;
          clearSpanTimer();
        }
      },
      { passive: true },
    );

    span.addEventListener('touchend', () => {
      if (this.longPressTimer !== null) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
      }
    });

    span.addEventListener('touchcancel', () => {
      if (this.longPressTimer !== null) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
      }
      clearSpanTimer();
    });

    span.addEventListener('mousedown', () => this.aplicarEfectoEmoji(span));

    return span;
  }

  private crearTriangulo(): HTMLElement {
    const tri = this.doc.createElement('i');
    tri.className = 'emoji-triangulo';
    tri.setAttribute('aria-hidden', 'true');
    return tri;
  }

  private aplicarEfectoEmoji(span: HTMLSpanElement): void {
    if (this.emojiActivo && this.emojiActivo !== span) {
      this.emojiActivo.style.transform = '';
      this.emojiActivo.style.filter = '';
    }
    span.style.transform = 'scale(1.05)';
    span.style.filter = 'drop-shadow(0 0 2px rgba(0, 0, 0, 0.7))';
    span.style.transition = 'transform 0.15s ease, filter 0.15s ease';
    this.emojiActivo = span;
  }

  private quitarEfectoEmojis(): void {
    if (this.emojiActivo) {
      this.emojiActivo.style.transform = '';
      this.emojiActivo.style.filter = '';
      this.emojiActivo = null;
    }
  }

  private crearTonePicker(): void {
    if (this.tonePickerEl) return;
    const el = this.doc.createElement('div');
    el.className = 'tone-picker';
    el.style.position = 'fixed';
    el.style.display = 'none';
    el.style.flexWrap = 'wrap';
    el.style.justifyContent = 'center';
    el.style.maxWidth = 'min(320px, calc(100vw - 16px))';
    el.style.maxHeight = '45vh';
    el.style.overflowY = 'auto';
    el.style.background = '#f9f9f9';
    el.style.border = '1px solid #ccc';
    el.style.borderRadius = '10px';
    el.style.padding = '6px';
    el.style.zIndex = '2000';
    el.style.gap = '6px';
    el.style.alignItems = 'center';
    el.style.boxShadow = '0 4px 14px rgba(0, 0, 0, 0.15)';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-hidden', 'true');
    this.doc.body.appendChild(el);

    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.escapeHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') this.cerrarTonePicker();
    };
    window.addEventListener('keydown', this.escapeHandler);

    this.tonePickerEl = el;
  }

  private mostrarTonePicker(
    entry: EmojiCatalogItem,
    validSkins: string[],
    targetEl: HTMLSpanElement,
    textNode: Text,
  ): void {
    this.crearTonePicker();
    if (!this.tonePickerEl) return;
    this.tonePickerEl.innerHTML = '';

    const variantes = Array.from(new Set([entry.emoji, ...validSkins]));

    variantes.forEach((variante) => {
      const btn = this.doc.createElement('button');
      btn.type = 'button';
      btn.className = 'tone-btn';
      btn.style.fontSize = '2rem';
      btn.style.padding = '2px';
      btn.style.border = 'none';
      btn.style.background = 'transparent';
      btn.textContent = variante;

      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (this.catalog.isEmojiSupported(variante)) {
          this.emojiSeleccionado.emit(variante);
          targetEl.dataset['emoji'] = variante;
          textNode.nodeValue = variante;
        }
        this.cerrarTonePicker();
      });

      this.tonePickerEl!.appendChild(btn);
    });

    this.posicionarTonePicker(targetEl);
  }

  private posicionarTonePicker(targetEl: HTMLElement): void {
    if (!this.tonePickerEl) return;
    const picker = this.tonePickerEl;
    picker.style.display = 'flex';
    picker.setAttribute('aria-hidden', 'false');
    picker.style.left = '0px';
    picker.style.top = '0px';

    requestAnimationFrame(() => {
      const rect = targetEl.getBoundingClientRect();
      const pickerRect = picker.getBoundingClientRect();
      let left = rect.left + (rect.width - pickerRect.width) / 2;
      let top = rect.top - pickerRect.height - 8;
      if (top < 8) top = rect.bottom + 8;
      if (left < 8) left = 8;
      if (left + pickerRect.width > window.innerWidth - 8) {
        left = window.innerWidth - pickerRect.width - 8;
      }
      if (top + pickerRect.height > window.innerHeight - 8) {
        top = Math.max(8, window.innerHeight - pickerRect.height - 8);
      }
      picker.style.left = `${Math.round(left)}px`;
      picker.style.top = `${Math.round(top)}px`;
    });

    if (this.outsideHandler) {
      this.doc.removeEventListener('pointerdown', this.outsideHandler, true);
      window.removeEventListener('scroll', this.cerrarTonePickerBound, true);
      window.removeEventListener('wheel', this.cerrarTonePickerBound, true);
      window.removeEventListener('touchmove', this.cerrarTonePickerBound, true);
    }

    this.tonePickerOpenTarget = targetEl;
    this.outsideHandler = (ev: PointerEvent) => {
      const path = ev.composedPath ? ev.composedPath() : [];
      if (
        (this.tonePickerEl && path.includes(this.tonePickerEl)) ||
        (this.tonePickerOpenTarget && path.includes(this.tonePickerOpenTarget))
      ) {
        return;
      }
      this.cerrarTonePicker();
    };

    setTimeout(() => {
      if (this.outsideHandler) {
        this.doc.addEventListener('pointerdown', this.outsideHandler, true);
      }
      window.addEventListener('scroll', this.cerrarTonePickerBound, true);
      window.addEventListener('wheel', this.cerrarTonePickerBound, true);
      window.addEventListener('touchmove', this.cerrarTonePickerBound, true);
    }, 0);
  }

  private cerrarTonePickerBound = () => {
    this.cerrarTonePicker();
  };

  private cerrarTonePicker(): void {
    if (!this.tonePickerEl) return;
    this.tonePickerEl.style.display = 'none';
    this.tonePickerEl.setAttribute('aria-hidden', 'true');
    this.tonePickerOpenTarget = null;

    if (this.outsideHandler) {
      this.doc.removeEventListener('pointerdown', this.outsideHandler, true);
      window.removeEventListener('scroll', this.cerrarTonePickerBound, true);
      window.removeEventListener('wheel', this.cerrarTonePickerBound, true);
      window.removeEventListener('touchmove', this.cerrarTonePickerBound, true);
      this.outsideHandler = null;
    }
  }
}
