import * as TabsPrimitive from '@radix-ui/react-tabs';
import { createContext, forwardRef, useContext, type ComponentPropsWithoutRef } from 'react';
import { cn } from '../lib/cn';
import { segmentedItemClass, segmentedTrackClass } from './segmented-control';

type TabsVariant = 'segmented' | 'underline';
const VariantContext = createContext<TabsVariant>('segmented');

export const Tabs = TabsPrimitive.Root;

export interface TabsListProps extends ComponentPropsWithoutRef<typeof TabsPrimitive.List> {
  /** segmented：macOS 分段控件外观（默认）；underline：下划线页签，适合面板顶部 */
  variant?: TabsVariant;
  size?: 'sm' | 'md';
}

export const TabsList = forwardRef<HTMLDivElement, TabsListProps>(function TabsList(
  { variant = 'segmented', size = 'md', className, ...props },
  ref,
) {
  return (
    <VariantContext.Provider value={variant}>
      <TabsPrimitive.List
        ref={ref}
        className={cn(
          variant === 'segmented'
            ? cn(segmentedTrackClass, size === 'sm' ? 'h-6 text-xs' : 'h-7 text-sm')
            : 'inline-flex h-8 items-center gap-4 border-b border-border text-sm',
          className,
        )}
        {...props}
      />
    </VariantContext.Provider>
  );
});

export const TabsTrigger = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>>(
  function TabsTrigger({ className, ...props }, ref) {
    const variant = useContext(VariantContext);
    return (
      <TabsPrimitive.Trigger
        ref={ref}
        className={cn(
          variant === 'segmented'
            ? segmentedItemClass
            : cn(
                'relative -mb-px inline-flex h-full items-center justify-center gap-1.5 border-b-2 border-transparent px-0.5',
                'font-medium whitespace-nowrap text-secondary outline-none select-none transition-colors hover:text-primary',
                'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
                'disabled:pointer-events-none disabled:opacity-40',
                'data-[state=active]:border-accent data-[state=active]:text-primary',
                '[&_svg]:size-3.5 [&_svg]:[stroke-width:1.75]',
              ),
          className,
        )}
        {...props}
      />
    );
  },
);

export const TabsContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof TabsPrimitive.Content>>(
  function TabsContent({ className, ...props }, ref) {
    return (
      <TabsPrimitive.Content
        ref={ref}
        className={cn('outline-none focus-visible:outline-2 focus-visible:outline-accent', className)}
        {...props}
      />
    );
  },
);
