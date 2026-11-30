import { render } from 'solid-js/web';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import App from './workbench/App';
import { MappingWindow } from './workbench/MappingWindow';
import { MAPPING_PANEL, type PanelId } from './bridge/panelLink';
import './workbench/theme.css';
import './workbench/placement/placement.css';

// The same entry serves every window; a guest picks its role from the window
// label Rust created it with (synchronously, before any IPC), so no URL
// parameter can be spoofed into a role.
const panel: PanelId | null = isTauri() && getCurrentWindow().label === MAPPING_PANEL ? MAPPING_PANEL : null;

render(() => (panel ? <MappingWindow /> : <App />), document.getElementById('root')!);
