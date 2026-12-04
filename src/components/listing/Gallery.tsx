import { useState } from 'react'

export function Gallery({ images, title }: { images: string[]; title: string }) {
  const [index, setIndex] = useState(0)
  if (images.length === 0) {
    return (
      <div className="panel muted grid aspect-[16/9] place-items-center text-sm">No photos</div>
    )
  }
  const current = images[Math.min(index, images.length - 1)]
  return (
    <div className="flex flex-col gap-2">
      <img
        src={current}
        alt={`${title}, photo ${index + 1} of ${images.length}`}
        referrerPolicy="no-referrer"
        className="aspect-[16/9] w-full rounded-xl bg-[var(--panel-muted)] object-cover"
      />
      {images.length > 1 && (
        <ul className="m-0 flex list-none gap-2 overflow-x-auto p-0 pb-1" aria-label="Photos">
          {images.map((src, i) => (
            <li key={src} className="shrink-0">
              <button
                type="button"
                onClick={() => setIndex(i)}
                aria-label={`Show photo ${i + 1}`}
                aria-current={i === index}
                className={`block overflow-hidden rounded-lg border-2 ${i === index ? 'border-[var(--accent)]' : 'border-transparent'}`}
              >
                <img
                  src={src}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="h-14 w-20 object-cover"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
