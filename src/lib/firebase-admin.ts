import fs from 'node:fs';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

function loadProjectId(): string | undefined {
  if (process.env['FIREBASE_PROJECT_ID']) {
    return process.env['FIREBASE_PROJECT_ID'];
  }
  try {
    const raw = fs.readFileSync(new URL('../../firebase-applet-config.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as { projectId?: string };
    return parsed.projectId;
  } catch {
    return undefined;
  }
}

const projectId = loadProjectId();
const adminApp = getApps().length
  ? getApp()
  : initializeApp(projectId ? { projectId } : undefined);

export const adminAuth = getAuth(adminApp);
