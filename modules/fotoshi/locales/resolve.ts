export function fotoshiTranslationsFor<T>(locale: string, packs: ReadonlyMap<string, T>) {
    const code = locale.toLowerCase();
    if (packs.has(code)) return packs.get(code);
    if (/^zh-(?:hans(?:-|$)|sg$)/.test(code)) return packs.get('zh-cn');
    return packs.get(code.split('-')[0]);
}
