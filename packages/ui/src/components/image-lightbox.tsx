import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { forwardRef, useState, type ImgHTMLAttributes } from 'react';
import { cn } from '../lib/cn';
import { useUiStrings } from '../lib/ui-strings';

export interface ImageLightboxProps {
  src: string;
  alt?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 全屏查看图片：Esc / 点击空白处 / 关闭按钮退出。 */
export function ImageLightbox({ src, alt, open, onOpenChange }: ImageLightboxProps) {
  const strings = useUiStrings();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay-strong backdrop-blur-sm data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 p-12 outline-none data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out"
          onClick={(e) => {
            if (e.target === e.currentTarget) onOpenChange(false);
          }}
        >
          <DialogPrimitive.Title className="sr-only">{alt || strings.imagePreview}</DialogPrimitive.Title>
          <img
            src={src}
            alt={alt ?? ''}
            className="max-h-[calc(100vh-120px)] max-w-full rounded-lg object-contain shadow-lg data-[state=open]:animate-pop-in"
            draggable={false}
          />
          {alt ? <div className="max-w-2xl truncate text-sm text-on-accent/80">{alt}</div> : null}
          <DialogPrimitive.Close
            aria-label={strings.close}
            className={cn(
              'absolute top-4 right-4 inline-flex size-9 items-center justify-center rounded-md text-on-accent/80 transition-colors',
              'hover:bg-on-accent/12 hover:text-on-accent focus-visible:outline-2 focus-visible:outline-on-accent',
            )}
          >
            <X className="size-5" strokeWidth={1.75} />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export type ZoomableImageProps = ImgHTMLAttributes<HTMLImageElement>;

/** 可点击放大的图片（Markdown 图片、附件缩略图使用）。 */
export const ZoomableImage = forwardRef<HTMLImageElement, ZoomableImageProps>(function ZoomableImage(
  { src, alt, className, onClick, ...props },
  ref,
) {
  const [open, setOpen] = useState(false);
  const url = typeof src === 'string' ? src : undefined;
  return (
    <>
      <img
        ref={ref}
        src={url}
        alt={alt ?? ''}
        loading="lazy"
        className={cn('cursor-zoom-in transition-opacity hover:opacity-90', className)}
        onClick={(e) => {
          onClick?.(e);
          if (!e.defaultPrevented && url) setOpen(true);
        }}
        {...props}
      />
      {url ? <ImageLightbox src={url} alt={alt} open={open} onOpenChange={setOpen} /> : null}
    </>
  );
});
