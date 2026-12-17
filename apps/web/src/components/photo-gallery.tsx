'use client';

import { useState } from 'react';

import { cx } from '@/lib/cx';

interface Photo {
  id: string;
  url: string;
}

/** The listing photos: one large, the rest as thumbnails to switch to. */
export function PhotoGallery({ photos, title }: { photos: Photo[]; title: string }) {
  const [selected, setSelected] = useState(0);
  const index = Math.min(selected, photos.length - 1);
  const current = photos[index];
  if (current === undefined) return null;

  return (
    <div>
      <div className="relative bg-raised">
        {/* Presigned storage URLs, which next/image would have to proxy. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={current.url}
          alt={`${title}, foto ${String(index + 1)} dari ${String(photos.length)}`}
          className="aspect-[4/3] max-h-[480px] w-full object-cover"
        />
        {photos.length > 1 ? (
          <span className="absolute bottom-3 right-3 rounded-[6px] bg-ink/75 px-1.5 font-mono text-[11px] leading-5 text-white">
            {index + 1}/{photos.length}
          </span>
        ) : null}
      </div>
      {photos.length > 1 ? (
        <div className="flex gap-2 overflow-x-auto px-5 pt-4 sm:px-6">
          {photos.map((photo, position) => (
            <button
              key={photo.id}
              type="button"
              aria-label={`Lihat foto ${String(position + 1)}`}
              aria-pressed={position === index}
              onClick={() => {
                setSelected(position);
              }}
              className={cx(
                'size-14 shrink-0 overflow-hidden rounded-[8px] border transition-[opacity,border-color] duration-150 ease-out',
                position === index ? 'border-ink' : 'border-line opacity-60 hover:opacity-100',
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.url} alt="" className="size-full object-cover" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
