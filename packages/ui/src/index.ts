// 工具
export { cn, type ClassValue } from './lib/cn';
export { useResolvedTheme, type ResolvedTheme } from './lib/use-theme';
export { copyText } from './lib/clipboard';
export { isMacPlatform, formatKey, formatShortcut } from './lib/platform';
export { UiStringsProvider, useUiStrings, getUiStrings, DEFAULT_UI_STRINGS, type UiStrings } from './lib/ui-strings';

// 基础组件
export { Button, buttonBase, buttonVariants, type ButtonProps, type ButtonVariant, type ButtonSize } from './components/button';
export { IconButton, type IconButtonProps } from './components/icon-button';
export { Input, fieldBase, type InputProps } from './components/input';
export { Textarea, type TextareaProps } from './components/textarea';
export { Select, type SelectProps, type SelectOption } from './components/select';
export { Switch, type SwitchProps } from './components/switch';
export { Checkbox, type CheckboxProps } from './components/checkbox';
export { ChoiceItem, type ChoiceItemProps } from './components/choice-item';
export { Tooltip, TooltipProvider, TooltipContent, type TooltipProps } from './components/tooltip';
export {
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  type DialogContentProps,
} from './components/dialog';
export { Popover, PopoverTrigger, PopoverAnchor, PopoverClose, PopoverContent, floatingSurface, glassSurface } from './components/popover';
export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuGroup,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuPortal,
  menuItemClass,
  menuContentClass,
  type DropdownMenuItemProps,
} from './components/dropdown-menu';
export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
  type ContextMenuItemProps,
} from './components/context-menu';
export { Toaster, toast, toastUndo, type ExternalToast, type ToasterProps } from './components/toast';
export { Kbd, parseShortcut, type KbdProps } from './components/kbd';
export { Tabs, TabsList, TabsTrigger, TabsContent, type TabsListProps } from './components/tabs';
export {
  SegmentedControl,
  segmentedTrackClass,
  segmentedItemClass,
  type SegmentedControlProps,
  type SegmentedOption,
} from './components/segmented-control';
export { GroupedList, GroupedRow, type GroupedListProps, type GroupedRowProps } from './components/grouped-list';
export { ScrollArea, type ScrollAreaProps } from './components/scroll-area';
export { Skeleton, type SkeletonProps } from './components/skeleton';
export { Badge, type BadgeProps, type BadgeTone } from './components/badge';
export { ToggleChip, type ToggleChipProps } from './components/toggle-chip';
export { EmptyState, type EmptyStateProps } from './components/empty-state';
export { Spinner, type SpinnerProps } from './components/spinner';
export { Progress, ProgressRing, type ProgressProps, type ProgressRingProps } from './components/progress';
export {
  CommandDialog,
  CommandGroup,
  CommandItem,
  CommandSeparator,
  CommandPalette,
  type CommandDialogProps,
  type CommandItemProps,
  type CommandAction,
  type CommandActionGroup,
  type CommandPaletteProps,
} from './components/command-palette';

// 展示组件
export { Chart, type ChartProps } from './components/chart';
export { CodeEditor, type CodeEditorProps } from './components/code-editor';
export { DiffView, type DiffComment, type DiffViewProps } from './components/diff-view';
export { findLanguage } from './components/codemirror-shared';
export { ImageLightbox, ZoomableImage, type ImageLightboxProps, type ZoomableImageProps } from './components/image-lightbox';

// Markdown
export { Markdown, type MarkdownProps } from './markdown/markdown';
export { CodeBlock, type CodeBlockProps } from './markdown/code-block';
export { HtmlPreview, type HtmlPreviewProps } from './markdown/html-preview';
export { preloadHighlighter, highlightCode } from './markdown/highlighter';
export {
  closeOpenMarkdown,
  hasUnclosedFence,
  normalizeMathDelimiters,
  splitMarkdownBlocks,
} from './markdown/close-open-markdown';

// 开发预览
export { ComponentGallery } from './dev/ComponentGallery';
