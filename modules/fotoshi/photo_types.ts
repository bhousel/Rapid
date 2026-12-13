import type { FotoshiGalleryPhoto, FotoshiViewerPlace } from '../ui/fotoshi/types.ts';

export interface FotoshiPhotoType {
  id: string;
  label: string;
  field: string;
}

const defaults: FotoshiPhotoType[] = [
    ['indoor', 'Indoor', 'scene_type'],
    ['outdoor', 'Outdoor', 'scene_type'],
    ['entrance', 'Entrance', 'photo_types'],
    ['food', 'Food', 'photo_types'],
    ['accessibility', 'Accessibility', 'photo_types'],
    ['menu', 'Menu', 'photo_types'],
    ['information', 'Information', 'photo_types'],
    ['construction', 'Construction', 'photo_types'],
    ['unclassified', 'Unclassified', 'unclassified']
].map(([id, label, field]) => ({ id, label, field }));

export function fotoshiPhotoTypeOptions(place: FotoshiViewerPlace) {
    const manifest = place.photoFilterManifest;
    const options = manifest?.version === 1 && Array.isArray(manifest.options) ? manifest.options : defaults;
    const known = options.filter(option => option && typeof option.id === 'string' &&
        typeof option.label === 'string' && ['scene_type', 'photo_types'].includes(option.field));
    const available = known.filter(option => place.images.some(image => matches(image, option)));
    const unclassified = options.find(option => option?.field === 'unclassified');
    if (unclassified && available.length && place.images.some(image => !known.some(option => matches(image, option)))) {
        available.push(unclassified);
    }
    return available;
}

function matches(image: FotoshiGalleryPhoto, option: FotoshiPhotoType) {
    return option.field === 'scene_type' ? image.scene_type === option.id : image.photo_types?.includes(option.id);
}

export function fotoshiPhotosByType(place: FotoshiViewerPlace, selected: ReadonlySet<string> | null) {
    if (!selected) return place.images;
    const options = fotoshiPhotoTypeOptions(place);
    return place.images.filter(image => {
        const types = options.filter(option => option.field !== 'unclassified' && matches(image, option));
        return types.length ? types.some(option => selected.has(option.id)) :
            options.some(option => option.field === 'unclassified' && selected.has(option.id));
    });
}
