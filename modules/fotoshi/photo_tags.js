// Read earlier keys for compatibility; new edits write fotoshi only.
export const fotoshiPhotoTagKeys = ['fotoshi', 'fotoshi:photo', 'image:fotoshi'];

export function fotoshiPhotoIDs(tags = {}) {
    return [...new Set(fotoshiPhotoTagKeys.flatMap(key =>
        (tags[key] || '').split(';').map(value => value.trim()).filter(Boolean)))];
}

export function hasFotoshiPhotoTag(tags = {}) {
    return fotoshiPhotoTagKeys.some(key => Object.prototype.hasOwnProperty.call(tags, key));
}

// Existing evidence is edited manually: never replace or expand a saved tag.
export function withFotoshiPhotoIDs(tags, ids) {
    const result = { ...tags };
    if (hasFotoshiPhotoTag(tags)) return result;
    const values = [...new Set(ids.filter(Boolean))];
    if (values.length) result.fotoshi = values.join(';');
    return result;
}
