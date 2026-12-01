import { render } from 'solid-js/web';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import App from './workbench/App';
import { PanelWindow } from './workbench/PanelWindow';
import { isPanelId } from './bridge/panelLink';
import './workbench/theme.css';
import './workbench/placement/placement.css';

// The same entry serves every window; a guest picks its role from the window
// label Rust created it with (synchronously, before any IPC), so no URL
// parameter can be spoofed into a role. Every label that is not a known
// panel's is the main window.
const label = isTauri() ? getCurrentWindow().label : '';
const panel = isPanelId(label) ? label : null;

render(() => (panel ? <PanelWindow panel={panel} /> : <App />), document.getElementById('root')!);
