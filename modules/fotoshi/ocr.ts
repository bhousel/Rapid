import { formatOpeningHoursText } from './opening_hours.ts';

// The proxy has a 25s upstream deadline; also bound browser/network stalls.
export const OCR_REQUEST_TIMEOUT_MS = 30_000;

// The image element's transformed rectangle includes the viewer's pan/zoom.
// object-fit contributes a second, centered content rectangle inside it.
interface ScreenPoint { x: number; y: number }
type PhotoRect = Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>;
type Crop = [number, number, number, number];

export function photoContentRect(rect: PhotoRect, naturalWidth: number, naturalHeight: number, fit: string) {
    const scale = (fit === 'contain' ? Math.min : Math.max)(rect.width / naturalWidth, rect.height / naturalHeight);
    const width = naturalWidth * scale;
    const height = naturalHeight * scale;
    return { left: rect.left + (rect.width - width) / 2, top: rect.top + (rect.height - height) / 2, width, height };
}

export function selectionBox(start: ScreenPoint, end: ScreenPoint, photo: PhotoRect, frame: DOMRectReadOnly): Crop | null {
    const left = Math.max(Math.min(start.x, end.x), photo.left, frame.left);
    const top = Math.max(Math.min(start.y, end.y), photo.top, frame.top);
    const right = Math.min(Math.max(start.x, end.x), photo.left + photo.width, frame.right);
    const bottom = Math.min(Math.max(start.y, end.y), photo.top + photo.height, frame.bottom);
    if (right - left < 8 || bottom - top < 8) return null;
    return [(left - photo.left) / photo.width, (top - photo.top) / photo.height, (right - left) / photo.width, (bottom - top) / photo.height];
}

export const ocrLabels = {
    read: 'Extract text', select: 'Drag a box around the text', whole: 'Read whole photo',
    loading: 'Reading text…', result: 'Text from photo', copy: 'Copy text', copied: 'Copied',
    change_case: 'Change letter case',
    format: 'Format Opening Hours', format_failed: 'Could not format opening hours.', undo: 'Undo',
    retry: 'Retry', close: 'Back to photo', empty: 'No readable text. Try a clearer area.',
    error: 'Could not read this area. Please try again.', limit: 'OCR limit reached. Please try again later.',
    small: 'Select a larger area.', review: 'check before using.', clipboard: 'Select the text and copy it with your keyboard.'
};

export function mountPhotoOcr(stage: HTMLElement, { getPhoto, endpoint, labels = ocrLabels }: {
    getPhoto: () => { id: string } | null;
    endpoint: string;
    labels?: typeof ocrLabels;
}) {
    let active = false;
    let start: ScreenPoint | null = null;
    let controller: AbortController | null = null;
    let generation = 0;
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent: HTMLElement, text?: string) => {
        const node = document.createElement(tag);
        node.className = className;
        if (text) node.textContent = text;
        parent.appendChild(node);
        return node;
    };
    const button = (parent: HTMLElement, className: string, text: string, click: () => void) => {
        const node = el('button', className, parent, text);
        node.type = 'button'; node.addEventListener('click', click); return node;
    };
    const toggle = button(stage, 'fotoshi-ocr-toggle', labels.read, () => active ? reset() : open());
    toggle.setAttribute('aria-pressed', 'false');
    toggle.setAttribute('aria-label', labels.read);
    toggle.setAttribute('title', labels.read);
    toggle.textContent = '';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M8 3H3v5 M16 3h5v5 M3 16v5h5 M21 16v5h-5 M8 8h8 M8 12h8 M8 16h5');
    icon.appendChild(path); toggle.appendChild(icon);
    // Run ahead of iD's document-level map-selection Escape binding.
    window.addEventListener('keydown', event => {
        if (active && event.key === 'Escape') {
            event.preventDefault(); event.stopImmediatePropagation();
            reset(); toggle.focus();
        }
    }, true);
    document.addEventListener('pointerdown', event => {
        if (active && event.target instanceof Node && !stage.closest('.fotoshi-wrapper')?.contains(event.target)) reset();
    }, true);
    const layer = el('div', 'fotoshi-ocr-layer', stage);
    layer.hidden = true;
    const rectangle = el('div', 'fotoshi-ocr-selection', layer);
    rectangle.hidden = true;
    const hint = el('div', 'fotoshi-ocr-hint', stage);
    hint.hidden = true;
    const instruction = el('span', '', hint, labels.select);
    instruction.setAttribute('role', 'status');
    const wholeImage = button(hint, '', labels.whole, () => read([0, 0, 1, 1]));
    const wrapper = stage.parentElement!;
    const panel = el('section', 'fotoshi-ocr-panel', wrapper);
    stage.after(panel);
    panel.hidden = true;
    panel.setAttribute('aria-label', labels.result);
    const header = el('div', 'fotoshi-ocr-header', panel);
    const resultTitle = el('strong', '', header, labels.result + ': ' + labels.review);
    const close = button(header, 'fotoshi-ocr-dismiss', '', () => { reset(); toggle.focus(); });
    const closeIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    closeIcon.setAttribute('class', 'icon'); closeIcon.setAttribute('aria-hidden', 'true');
    const closeUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    closeUse.setAttribute('href', '#rapid-icon-close');
    closeIcon.appendChild(closeUse); close.appendChild(closeIcon);
    close.setAttribute('aria-label', labels.close);
    close.setAttribute('title', labels.close);
    const status = el('p', 'fotoshi-ocr-status', header);
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const text = el('textarea', 'fotoshi-ocr-text', panel);
    text.setAttribute('aria-label', labels.result); text.setAttribute('dir', 'auto');
    text.spellcheck = false;
    const actions = el('div', 'fotoshi-ocr-actions', panel);
    const recovery = el('div', 'fotoshi-ocr-recovery', actions);
    const retry = button(recovery, 'fotoshi-ocr-icon-action fotoshi-ocr-retry', '', () => open(true));
    const formatting = el('div', 'fotoshi-ocr-formatting', actions);
    const history: { value: string; start: number; end: number }[] = [];
    const format = button(formatting, 'fotoshi-ocr-format', labels.format, () => {
        const start = text.selectionStart;
        const end = text.selectionEnd;
        const selected = end > start;
        const result = formatOpeningHoursText(selected ? text.value.slice(start, end) : text.value);
        if ('error' in result) { status.textContent = labels.format_failed; return; }
        replaceText(result.value, start, end);
    });
    const changeCase = button(formatting, 'fotoshi-ocr-case', 'Aa', () => {
        const { selectionStart: start, selectionEnd: end } = text;
        const value = end > start ? text.value.slice(start, end) : text.value;
        const upper = value.toLocaleUpperCase();
        const lower = value.toLocaleLowerCase();
        const capitalized = lower.replace(/(?<![\p{L}\p{M}])\p{L}/gu, letter => letter.toLocaleUpperCase());
        replaceText(value === upper ? lower : value === lower ? capitalized : upper, start, end);
    });
    changeCase.setAttribute('aria-label', labels.change_case);
    changeCase.title = labels.change_case;

    function replaceText(value: string, start: number, end: number) {
        const before = { value: text.value, start, end };
        if (end > start) text.setRangeText(value, start, end, 'select');
        else { text.value = value; text.setSelectionRange(0, 0); }
        if (before.value !== text.value) {
            history.push(before);
            if (history.length > 20) history.shift();
        }
        status.textContent = '';
        text.focus(); updateFormatting();
    }
    const undo = button(recovery, 'fotoshi-ocr-undo fotoshi-ocr-icon-action', '', () => {
        const before = history.pop();
        if (!before) return;
        text.value = before.value;
        text.focus(); text.setSelectionRange(before.start, before.end);
        status.textContent = ''; updateFormatting();
    });
    function actionIcon(control: HTMLButtonElement, reference: string, label: string) {
        control.setAttribute('aria-label', label); control.setAttribute('title', label);
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', reference); svg.appendChild(use); control.appendChild(svg);
    }
    actionIcon(retry, '#fas-rotate', labels.retry);
    const retryLabel = el('span', '', retry, labels.retry);
    actionIcon(undo, '#rapid-icon-undo', labels.undo);
    function updateFormatting() {
        format.disabled = Boolean(text.hidden || !text.value.trim());
        changeCase.disabled = Boolean(text.hidden) || text.value.toLocaleLowerCase() === text.value.toLocaleUpperCase();
        format.title = labels.format;
        undo.disabled = Boolean(text.hidden) || !history.length;
    }
    formatting.addEventListener('mousedown', event => event.preventDefault());
    text.addEventListener('select', updateFormatting);
    updateFormatting();
    const copy = button(actions, 'fotoshi-ocr-copy', '', async () => {
        try {
            await navigator.clipboard.writeText(text.value);
            status.textContent = labels.copied;
        } catch {
            text.focus(); text.select(); status.textContent = labels.clipboard;
        }
    });
    copy.setAttribute('aria-label', labels.copy); copy.setAttribute('title', labels.copy);
    const copyIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    copyIcon.setAttribute('class', 'icon'); copyIcon.setAttribute('aria-hidden', 'true');
    const copyUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    copyUse.setAttribute('href', '#rapid-operation-copy');
    copyIcon.appendChild(copyUse); copy.appendChild(copyIcon);
    text.addEventListener('input', () => {
        history.length = 0; // Never let format-undo erase later manual corrections.
        copy.disabled = !text.value.trim(); status.textContent = ''; updateFormatting();
    });

    function reset() {
        generation++; controller?.abort(); controller = null; active = false; start = null;
        layer.hidden = true; hint.hidden = true; panel.hidden = true; rectangle.hidden = true;
        wrapper.style.removeProperty('--fotoshi-ocr-height');
        toggle.setAttribute('aria-pressed', 'false');
        stage.classList.remove('fotoshi-ocr-active');
        text.value = ''; history.length = 0; updateFormatting();
    }
    function open(retryScan = false) {
        if (retryScan) {
            generation++;
            controller?.abort();
            controller = null;
            start = null;
            rectangle.hidden = true;
            panel.setAttribute('aria-busy', 'false');
            status.textContent = labels.select;
        } else {
            reset();
        }
        const image = stage.querySelector<HTMLImageElement>('.fotoshi-image');
        if (!getPhoto() || !image?.naturalWidth) return;
        active = true; layer.hidden = false; hint.hidden = false;
        toggle.setAttribute('aria-pressed', 'true');
        stage.classList.add('fotoshi-ocr-active');
        instruction.textContent = labels.select;
    }
    function photoRect() {
        const image = stage.querySelector<HTMLImageElement>('.fotoshi-image');
        return photoContentRect(image!.getBoundingClientRect(), image!.naturalWidth, image!.naturalHeight, getComputedStyle(image!).objectFit);
    }
    function draw(end: ScreenPoint) {
        if (!start) return null;
        const frame = stage.getBoundingClientRect();
        const photo = photoRect();
        const box = selectionBox(start, end, photo, frame);
        rectangle.hidden = !box;
        if (box) Object.assign(rectangle.style, { left: `${photo.left + box[0] * photo.width - frame.left}px`, top: `${photo.top + box[1] * photo.height - frame.top}px`, width: `${box[2] * photo.width}px`, height: `${box[3] * photo.height}px` });
        return box;
    }
    layer.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        const p = photoRect();
        if (event.clientX < p.left || event.clientY < p.top || event.clientX > p.left + p.width || event.clientY > p.top + p.height) return;
        start = { x: event.clientX, y: event.clientY }; layer.setPointerCapture(event.pointerId);
    });
    layer.addEventListener('pointermove', event => { if (start) draw({ x: event.clientX, y: event.clientY }); });
    layer.addEventListener('pointerup', event => {
        if (!start) return;
        const box = draw({ x: event.clientX, y: event.clientY }); start = null;
        if (box) read(box); else instruction.textContent = labels.small;
    });
    layer.addEventListener('pointercancel', () => { start = null; rectangle.hidden = true; });
    layer.addEventListener('wheel', event => { event.preventDefault(); event.stopPropagation(); }, { passive: false });

    async function read(box: Crop) {
        const photo = getPhoto();
        if (!photo) return;
        const oid = photo.id;
        const current = ++generation;
        controller?.abort();
        const request = new AbortController();
        controller = request;
        const deadline = setTimeout(() => request.abort(), OCR_REQUEST_TIMEOUT_MS);
        if (panel.hidden) {
            const height = wrapper.getBoundingClientRect().height;
            if (height > 0) wrapper.style.setProperty('--fotoshi-ocr-height', height + 'px');
        }
        layer.hidden = true; hint.hidden = true; panel.hidden = false;
        text.hidden = true; copy.disabled = true; updateFormatting();
        status.textContent = labels.loading; panel.setAttribute('aria-busy', 'true');
        try {
            const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photo_id: oid, box }), signal: request.signal });
            if (current !== generation || getPhoto()?.id !== oid) return;
            if (!response.ok) { status.textContent = response.status === 429 ? labels.limit : labels.error; return; }
            const result = await response.json();
            if (current !== generation || getPhoto()?.id !== oid) return;
            if (typeof result.text !== 'string') throw new Error('Invalid OCR response');
            text.value = result.text; text.hidden = !result.text; copy.disabled = !result.text;
            history.length = 0; text.setSelectionRange(0, 0); updateFormatting();
            status.textContent = result.text ? '' : labels.empty;
            if (result.text) text.focus();
        } catch {
            // Closing/changing photos increments generation before aborting.
            // An abort of the current request is a timeout and must leave loading.
            if (current === generation) status.textContent = labels.error;
        } finally {
            clearTimeout(deadline);
            if (controller === request) controller = null;
            if (current === generation) panel.setAttribute('aria-busy', 'false');
        }
    }
    // Refresh labels without replacing editable text, selection or undo history.
    function updateLabels(next: typeof ocrLabels) {
        const key = (Object.keys(labels) as (keyof typeof ocrLabels)[]).find(key => labels[key] === status.textContent);
        labels = next;
        if (key) status.textContent = labels[key];
        for (const [control, label] of [[toggle, labels.read], [close, labels.close], [retry, labels.retry], [undo, labels.undo], [copy, labels.copy]] as const) {
            control.setAttribute('aria-label', label); control.setAttribute('title', label);
        }
        instruction.textContent = labels.select;
        wholeImage.textContent = labels.whole;
        resultTitle.textContent = labels.result + ': ' + labels.review;
        retryLabel.textContent = labels.retry;
        panel.setAttribute('aria-label', labels.result);
        text.setAttribute('aria-label', labels.result);
        format.textContent = labels.format;
        changeCase.setAttribute('aria-label', labels.change_case);
        changeCase.title = labels.change_case;
        updateFormatting();
    }
    return { reset, updateLabels, cancel: () => { if (!active) return false; reset(); toggle.focus(); return true; } };
}
