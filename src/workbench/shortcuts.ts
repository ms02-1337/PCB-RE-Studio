// Per-tab keyboard shortcut reference for the tab-row help card. Every entry
// mirrors an actual handler in the code (App.tsx globals, CanvasStage /
// Toolbar, VisualCanvas, SchematicPanel); nothing speculative. Tabs without
// their own keys stay honest and show only the global section.

export type TabName =
  | "Projects"
  | "Board Mapping"
  | "Visual Editor"
  | "Schematic"
  | "BOM"
  | "Nets";

export interface ShortcutEntry {
  /** Key combination as shown in <kbd> chips; "+" separates simultaneous keys. */
  keys: string;
  label: string;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutEntry[];
}

/** Global combinations handled at the app level on every tab. */
const ALL_TABS: ShortcutGroup = {
  title: "All tabs",
  items: [
    { keys: "Ctrl+S", label: "Save project" },
    { keys: "Ctrl+Z", label: "Undo edits (Board Mapping, Visual Editor, Schematic)" },
    { keys: "Ctrl+Y", label: "Redo edits (Board Mapping, Visual Editor, Schematic)" },
    { keys: "← →", label: "Move between workspace tabs" },
  ],
};

const TAB_SHORTCUTS: Record<TabName, ShortcutGroup[]> = {
  Projects: [],
  "Board Mapping": [
    {
      title: "Tools",
      items: [
        { keys: "V", label: "Select" },
        { keys: "R", label: "Rectangle" },
        { keys: "E", label: "Ellipse" },
        { keys: "S", label: "Square" },
        { keys: "O", label: "Circle" },
        { keys: "P", label: "Polygon" },
        { keys: "C", label: "Crop" },
        { keys: "H", label: "Pan" },
      ],
    },
    {
      title: "Drawing",
      items: [
        { keys: "Shift", label: "Constrain while drawing (Square / Circle stay equal)" },
        { keys: "Enter", label: "Close polygon" },
        { keys: "Backspace", label: "Remove last polygon point" },
        { keys: "Escape", label: "Cancel drawing / clear selection" },
      ],
    },
    {
      title: "Selection",
      items: [
        { keys: "Click", label: "Select a marking" },
        { keys: "Shift+Click", label: "Add / remove from selection" },
        { keys: "Shift+Drag", label: "Rubber-band multi-select" },
        { keys: "Drag", label: "Move all selected together" },
      ],
    },
    {
      title: "Edit",
      items: [
        { keys: "Delete", label: "Delete selection (unlocked only)" },
        { keys: "Arrow keys", label: "Nudge selection 1 px" },
        { keys: "Shift+Arrows", label: "Nudge selection 10 px" },
        { keys: "Ctrl+C", label: "Copy marking" },
        { keys: "Ctrl+V", label: "Paste marking or image" },
        { keys: "Ctrl+D", label: "Duplicate marking" },
      ],
    },
    {
      title: "View",
      items: [
        { keys: "0", label: "Fit to view" },
        { keys: "1", label: "Zoom 100%" },
        { keys: "+ / −", label: "Zoom in / out" },
        { keys: "Space", label: "Hold, then drag to pan" },
        { keys: "Wheel", label: "Zoom" },
        { keys: "Shift+R", label: "Rotate view right" },
        { keys: "Shift+L", label: "Rotate view left" },
        { keys: "Shift+H", label: "Flip view horizontally" },
        { keys: "Shift+V", label: "Flip view vertically" },
      ],
    },
  ],
  "Visual Editor": [
    {
      title: "Edit",
      items: [
        { keys: "Delete", label: "Delete selection" },
        { keys: "Arrow keys", label: "Nudge selection" },
        { keys: "Ctrl+A", label: "Select all copper, components and pads" },
        { keys: "Escape", label: "Cancel active tool / clear selection" },
        { keys: "Enter", label: "Apply Deskew (while the tool runs)" },
        { keys: "R", label: "Rotate while placing a component" },
        { keys: "Click", label: "Select; a component also selects its symbols in the Schematic" },
      ],
    },
    {
      title: "View",
      items: [
        { keys: "0", label: "Fit to view" },
        { keys: "1", label: "Zoom 100%" },
        { keys: "Wheel", label: "Zoom" },
      ],
    },
  ],
  Schematic: [
    {
      title: "Editing",
      items: [
        { keys: "Delete", label: "Remove selected wire / joint" },
        { keys: "R", label: "Rotate while placing a symbol" },
        { keys: "Enter", label: "Finish the active wire" },
        { keys: "Escape", label: "Cancel / clear selection" },
      ],
    },
    {
      title: "Selection",
      items: [
        { keys: "Click", label: "Select a symbol (selects its component in the Visual Editor too)" },
        { keys: "Shift+Click", label: "Add / remove a symbol from the selection" },
        { keys: "Space", label: "Select the focused symbol" },
        { keys: "Double-click", label: "Locate the symbol's component on the PCB" },
      ],
    },
  ],
  BOM: [],
  Nets: [],
};

/** Groups for a tab: its own groups first, then the global section. */
export function shortcutGroups(tab: TabName): ShortcutGroup[] {
  return [...TAB_SHORTCUTS[tab], ALL_TABS];
}

/** Whether the tab defines its own shortcuts (the card notes it otherwise). */
export function tabHasShortcuts(tab: TabName): boolean {
  return TAB_SHORTCUTS[tab].length > 0;
}
