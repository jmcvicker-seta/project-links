import { kvs } from '@forge/kvs';

const STATE_KEY = 'project-links-schemes-v1';

/**
 * @typedef {{ id: string; name: string; typeNames: string[]; defaultPanelLinkType?: string | null }} LinkScheme
 * typeNames: Jira link type `name` for symmetric types, or `name|outward` / `name|inward` for directional types.
 * defaultPanelLinkType: optional panel token (`name` or `name|outward` / `name|inward`) pre-selected in the issue panel; omit or null for first alphabetical.
 * Legacy schemes may store a plain directional `name` (treated as both directions when resolving the panel).
 * @typedef {{ schemes: LinkScheme[]; projectToSchemeId: Record<string, string>; defaultSchemeId: string | null }} SchemeAppState
 */

/** @returns {Promise<SchemeAppState>} */
export async function loadSchemeState() {
  const raw = await kvs.get(STATE_KEY);
  if (!raw || typeof raw !== 'object') {
    return { schemes: [], projectToSchemeId: {}, defaultSchemeId: null };
  }
  const schemes = Array.isArray(raw.schemes) ? raw.schemes : [];
  const projectToSchemeId =
    raw.projectToSchemeId && typeof raw.projectToSchemeId === 'object'
      ? raw.projectToSchemeId
      : {};
  const defaultSchemeId =
    typeof raw.defaultSchemeId === 'string' && raw.defaultSchemeId.trim()
      ? raw.defaultSchemeId.trim()
      : null;
  return { schemes, projectToSchemeId, defaultSchemeId };
}

/** @param {SchemeAppState} state */
export async function saveSchemeState(state) {
  await kvs.set(STATE_KEY, {
    schemes: state.schemes,
    projectToSchemeId: state.projectToSchemeId,
    defaultSchemeId: state.defaultSchemeId ?? null,
  });
}

/**
 * Resolve scheme for a project from already-loaded state (avoids duplicate KVS reads).
 * @param {string} projectKey
 * @param {SchemeAppState} state
 */
export function getSchemeForProjectKey(projectKey, state) {
  if (!projectKey || !state) return null;
  const explicitId = state.projectToSchemeId[projectKey];
  if (explicitId) {
    const fromExplicit = state.schemes.find((s) => s.id === explicitId) ?? null;
    if (fromExplicit) return fromExplicit;
  }
  const defId = state.defaultSchemeId;
  if (defId) {
    const fromDefault = state.schemes.find((s) => s.id === defId) ?? null;
    if (fromDefault) return fromDefault;
  }
  return null;
}
