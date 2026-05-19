import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { randomUUID } from 'crypto';
import {
  loadSchemeState,
  saveSchemeState,
  getSchemeForProjectKey,
} from './scheme-state.js';

const resolver = new Resolver();

/** @typedef {{ baseName: string; direction: 'outward' | 'inward' | null }} ParsedLinkSelection */

/**
 * Issue panel / scheme values: `Relates` (symmetric) or `Blocks|outward` / `Blocks|inward`.
 * @param {string} linkTypeName
 * @returns {ParsedLinkSelection}
 */
function parseLinkTypeSelection(linkTypeName) {
  if (typeof linkTypeName !== 'string') return { baseName: '', direction: null };
  const pipe = linkTypeName.indexOf('|');
  if (pipe === -1) return { baseName: linkTypeName, direction: null };
  const baseName = linkTypeName.slice(0, pipe);
  const direction = linkTypeName.slice(pipe + 1);
  if (direction === 'outward' || direction === 'inward') return { baseName, direction };
  return { baseName: linkTypeName, direction: null };
}

function linkTypeByName(issueLinkTypes) {
  return Object.fromEntries(issueLinkTypes.map((t) => [t.name, t]));
}

/**
 * Scheme `typeNames` → selectable tokens for the issue panel (legacy plain directional names = both ways).
 * @param {string[] | undefined} typeNames
 * @param {Array<{ name: string; inward: string; outward: string }>} issueLinkTypes
 * @returns {string[]}
 */
function expandSchemeToSelectableTokens(typeNames, issueLinkTypes) {
  const byName = linkTypeByName(issueLinkTypes);
  const seen = new Set();
  const out = [];
  const push = (tok) => {
    if (seen.has(tok)) return;
    seen.add(tok);
    out.push(tok);
  };
  for (const raw of typeNames || []) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const pipe = raw.indexOf('|');
    if (pipe === -1) {
      const t = byName[raw];
      if (!t) continue;
      if (t.inward === t.outward) {
        push(raw);
      } else {
        push(`${raw}|outward`);
        push(`${raw}|inward`);
      }
    } else {
      const base = raw.slice(0, pipe);
      const dir = raw.slice(pipe + 1);
      if (dir !== 'outward' && dir !== 'inward') continue;
      const t = byName[base];
      if (!t || t.inward === t.outward) continue;
      push(`${base}|${dir}`);
    }
  }
  return out;
}

/**
 * @param {unknown} raw
 * @param {string[]} validatedTypeNames
 * @param {Array<{ name: string; inward: string; outward: string }>} issueLinkTypes
 * @returns {string | null}
 */
function normalizeSchemeDefaultPanelLinkType(raw, validatedTypeNames, issueLinkTypes) {
  const token = typeof raw === 'string' ? raw.trim() : '';
  if (!token) return null;
  const allowed = new Set(
    expandSchemeToSelectableTokens(validatedTypeNames, issueLinkTypes)
  );
  return allowed.has(token) ? token : null;
}

/** Pick the issue panel’s initial link type: scheme default if still allowed, else first sorted option. */
function resolveIssuePanelDefaultLinkTypeName(scheme, sortedPanelLinkTypes) {
  const names = new Set((sortedPanelLinkTypes || []).map((t) => t.name));
  const pref = scheme?.defaultPanelLinkType;
  if (typeof pref === 'string' && pref.trim() && names.has(pref.trim())) {
    return pref.trim();
  }
  return sortedPanelLinkTypes[0]?.name ?? null;
}

function selectableTokenToPanelOption(token, byName) {
  const pipe = token.indexOf('|');
  if (pipe === -1) {
    const t = byName[token];
    if (!t) return null;
    return {
      id: t.id,
      name: token,
      inward: t.inward,
      outward: t.outward,
      label: t.inward,
    };
  }
  const base = token.slice(0, pipe);
  const dir = token.slice(pipe + 1);
  const t = byName[base];
  if (!t) return null;
  const label = dir === 'outward' ? t.outward : t.inward;
  return {
    id: t.id,
    name: token,
    inward: t.inward,
    outward: t.outward,
    label,
  };
}

/** Issue panel dropdown: group by Jira link type name, then outward before inward (symmetric rows first). */
function sortPanelLinkTypesByTypeAndDirection(linkTypes) {
  const directionRank = (d) => {
    if (d === null) return 0;
    if (d === 'outward') return 1;
    if (d === 'inward') return 2;
    return 3;
  };
  linkTypes.sort((a, b) => {
    const pa = parseLinkTypeSelection(a.name);
    const pb = parseLinkTypeSelection(b.name);
    const byBase = pa.baseName.localeCompare(pb.baseName, undefined, { sensitivity: 'base' });
    if (byBase !== 0) return byBase;
    return directionRank(pa.direction) - directionRank(pb.direction);
  });
}

/**
 * Posts a normal issue comment as the invoking user (shows their name on History). Used when the link itself is created asApp.
 */
async function postIssueCommentAsUser(issueKey, plainText) {
  const adfBody = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: plainText }],
      },
    ],
  };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: adfBody }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Comment failed: ${res.status} ${text}`);
  }
}

function getIssueKey(context) {
  return (
    context?.extension?.issue?.key ||
    context?.extensionContext?.issue?.key ||
    context?.jira?.issue?.key
  );
}

/** Fetch all issue link types from Jira. */
async function fetchIssueLinkTypes() {
  const response = await api.asApp().requestJira(
    route`/rest/api/3/issueLinkType`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to fetch link types: ${response.status} ${text}`);
  }
  const data = await response.json();
  return data.issueLinkTypes || [];
}

/** Get project key for the current issue (from issue context). */
async function getProjectKeyForCurrentIssue(context) {
  const issueKey = getIssueKey(context);
  if (!issueKey) return null;
  const response = await api.asUser().requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=project`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) return null;
  const data = await response.json();
  return data.fields?.project?.key ?? null;
}

/** All Jira projects the current user can browse (for admin “no scheme” list). */
async function fetchAllProjectsVisibleToUser() {
  const listResponse = await api.asUser().requestJira(route`/rest/api/3/project`, {
    headers: { Accept: 'application/json' },
  });
  if (listResponse.ok) {
    const data = await listResponse.json();
    if (Array.isArray(data)) return data;
    if (data?.values && Array.isArray(data.values)) return data.values;
  }
  const all = [];
  let startAt = 0;
  const maxResults = 50;
  for (;;) {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/project/search?startAt=${startAt}&maxResults=${maxResults}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to list projects: ${response.status} ${text}`);
    }
    const data = await response.json();
    const values = data.values || [];
    all.push(...values);
    if (values.length < maxResults || data.isLast === true) break;
    startAt += maxResults;
  }
  return all;
}

/** Projects where the issue panel would have no link types (no explicit/default scheme, or scheme has no types). */
function computeProjectsWithoutScheme(state, projects) {
  return projects
    .filter((p) => {
      if (!p?.key) return false;
      const scheme = getSchemeForProjectKey(p.key, state);
      return !scheme?.typeNames?.length;
    })
    .map((p) => ({ key: p.key, name: p.name || p.key, id: p.id }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** True if the invoking user has the global "Administer Jira" permission (site / product admin). */
async function assertJiraAdministrator() {
  const response = await api.asUser().requestJira(
    route`/rest/api/3/mypermissions?permissions=ADMINISTER`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Could not verify administrator access: ${response.status} ${text}`);
  }
  const data = await response.json();
  const ok = data.permissions?.ADMINISTER?.havePermission === true;
  if (!ok) {
    throw new Error(
      'Only Jira administrators can manage link schemes. Project administrators cannot edit schemes.'
    );
  }
}

/** Allowed type names for a project: only those defined on the assigned scheme. */
async function getEffectiveAllowedTypeNames(projectKey) {
  if (!projectKey) return [];
  const state = await loadSchemeState();
  const scheme = getSchemeForProjectKey(projectKey, state);
  if (!scheme?.typeNames?.length) return [];
  return scheme.typeNames;
}

/**
 * Escape a string for safe use inside JQL double-quoted text (escape \ and ").
 */
function escapeJql(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

resolver.define('searchIssues', async (req) => {
  const { query } = req.payload || {};
  const currentKey = getIssueKey(req.context);
  const q = (query || '').trim();
  if (q.length < 2) return [];

  const escaped = escapeJql(q);
  const jql = `(key ~ "${escaped}*" OR summary ~ "${escaped}*") ORDER BY key ASC`;
  const response = await api.asUser().requestJira(
    route`/rest/api/3/search/jql?jql=${jql}&fields=summary&maxResults=15`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Search failed: ${response.status} ${text}`);
  }
  const data = await response.json();
  const issues = (data.issues || [])
    .filter((issue) => issue.key !== currentKey)
    .map((issue) => ({
      key: issue.key,
      summary: issue.fields?.summary || '',
    }));
  return issues;
});

/**
 * Single round-trip for the issue panel: one Jira issue request plus parallel link types + storage.
 * Avoids multiple concurrent `invoke` calls (and duplicate issue fetches), which can trigger Forge
 * bridge errors such as “Window did not load after 20000ms”.
 */
resolver.define('issuePanelLoad', async (req) => {
  const issueKey = getIssueKey(req.context);
  if (!issueKey) throw new Error('Issue key not found in context');

  const [issueRes, issueLinkTypes, schemeState] = await Promise.all([
    api.asApp().requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=project`,
      { headers: { Accept: 'application/json' } }
    ),
    fetchIssueLinkTypes(),
    loadSchemeState(),
  ]);

  if (!issueRes.ok) {
    const text = await issueRes.text();
    throw new Error(`Failed to fetch issue: ${issueRes.status} ${text}`);
  }

  const issueData = await issueRes.json();
  const projectKey = issueData.fields?.project?.key ?? null;
  const scheme = projectKey ? getSchemeForProjectKey(projectKey, schemeState) : null;
  const typeNames = scheme?.typeNames?.length ? scheme.typeNames : [];
  const byName = linkTypeByName(issueLinkTypes);
  const tokens = expandSchemeToSelectableTokens(typeNames, issueLinkTypes);
  const linkTypes = tokens
    .map((token) => selectableTokenToPanelOption(token, byName))
    .filter(Boolean);
  sortPanelLinkTypesByTypeAndDirection(linkTypes);

  const defaultLinkTypeName = resolveIssuePanelDefaultLinkTypeName(scheme, linkTypes);

  return { issueKey, linkTypes, defaultLinkTypeName };
});

resolver.define('createLink', async (req) => {
  const { targetIssueKey, linkTypeName } = req.payload || {};
  if (!targetIssueKey || !linkTypeName) {
    throw new Error('targetIssueKey and linkTypeName are required');
  }

  const issueKey = getIssueKey(req.context);
  if (!issueKey) throw new Error('Issue key not found in context');
  if (issueKey === targetIssueKey) {
    throw new Error('Cannot link an issue to itself');
  }

  const issueLinkTypes = await fetchIssueLinkTypes();
  const { baseName, direction: selectionDirection } = parseLinkTypeSelection(linkTypeName);
  if (!baseName || !issueLinkTypes.some((t) => t.name === baseName)) {
    throw new Error(`Link type "${linkTypeName}" is not valid.`);
  }
  const jiraTypeName = baseName;

  const projectKey = await getProjectKeyForCurrentIssue(req.context);
  let effectiveSelection = linkTypeName;
  if (projectKey) {
    const typeNames = await getEffectiveAllowedTypeNames(projectKey);
    const allowedTokens = expandSchemeToSelectableTokens(typeNames, issueLinkTypes);
    if (!allowedTokens.includes(linkTypeName)) {
      const t = issueLinkTypes.find((x) => x.name === baseName);
      if (
        selectionDirection === null &&
        t &&
        t.inward !== t.outward &&
        (typeNames || []).includes(baseName)
      ) {
        effectiveSelection = `${baseName}|inward`;
      } else {
        throw new Error(`Link type "${linkTypeName}" is not enabled for this project.`);
      }
    }
  }

  const { direction } = parseLinkTypeSelection(effectiveSelection);
  let inwardIssueKey;
  let outwardIssueKey;
  // Jira: outwardIssue is described with the type's *outward* name toward inwardIssue (e.g. outward blocks inward).
  // Panel token `base|outward` labels the outward phrase ("blocks") → current issue must be the outward side.
  // Token `base|inward` / symmetric / legacy → current issue on the inward side ("is blocked by" toward target).
  if (direction === 'inward') {
    outwardIssueKey = issueKey;
    inwardIssueKey = targetIssueKey;
  } else {
    inwardIssueKey = issueKey;
    outwardIssueKey = targetIssueKey;
  }

  const body = {
    type: { name: jiraTypeName },
    inwardIssue: { key: inwardIssueKey },
    outwardIssue: { key: outwardIssueKey },
  };

  const response = await api.asApp().requestJira(route`/rest/api/3/issueLink`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to create link: ${response.status} ${text}`);
  }

  const typeMeta = issueLinkTypes.find((t) => t.name === jiraTypeName);
  let linkTypeLabel = '';
  if (outwardIssueKey === issueKey) {
    linkTypeLabel = typeMeta.inward;
  } else {
    linkTypeLabel = typeMeta.outward;
  }
  const auditLine = `Added link: This issue ${linkTypeLabel} ${targetIssueKey} using Project Links`;

  let auditCommentPosted = false;
  let auditCommentError = null;
  try {
    await postIssueCommentAsUser(issueKey, auditLine);
    auditCommentPosted = true;
  } catch (e) {
    auditCommentError = e instanceof Error ? e.message : String(e);
  }

  return {
    success: true,
    auditCommentPosted,
    ...(auditCommentError ? { auditCommentError } : {}),
  };
});

async function validateSchemeTypeNames(typeNames, issueLinkTypesPreloaded) {
  const issueLinkTypes =
    issueLinkTypesPreloaded ?? (await fetchIssueLinkTypes());
  const valid = new Set(issueLinkTypes.map((t) => t.name));
  const byName = linkTypeByName(issueLinkTypes);
  const filtered = [];
  for (const raw of typeNames || []) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const pipe = raw.indexOf('|');
    if (pipe === -1) {
      if (!valid.has(raw)) continue;
      filtered.push(raw);
    } else {
      const base = raw.slice(0, pipe);
      const dir = raw.slice(pipe + 1);
      if (!valid.has(base)) continue;
      if (dir !== 'outward' && dir !== 'inward') continue;
      const t = byName[base];
      if (!t || t.inward === t.outward) continue;
      filtered.push(raw);
    }
  }
  if (filtered.length === 0) {
    throw new Error('Select at least one valid issue link type.');
  }
  return filtered;
}

/** Admin UI + API: schemes, assignments, and issue link types (fast path — no full Jira project list). */
resolver.define('adminLoad', async () => {
  await assertJiraAdministrator();
  const [issueLinkTypes, state] = await Promise.all([
    fetchIssueLinkTypes(),
    loadSchemeState(),
  ]);
  return {
    issueLinkTypes: issueLinkTypes.map((t) => ({
      id: t.id,
      name: t.name,
      inward: t.inward,
      outward: t.outward,
    })),
    schemes: state.schemes,
    projectToSchemeId: state.projectToSchemeId,
    defaultSchemeId: state.defaultSchemeId ?? null,
  };
});

/** Projects with no scheme — separate resolver so the admin panel can load before this finishes (avoids bridge timeouts). */
resolver.define('adminListProjectsWithoutScheme', async () => {
  await assertJiraAdministrator();
  const state = await loadSchemeState();
  const allProjects = await fetchAllProjectsVisibleToUser();
  const projectsWithoutScheme = computeProjectsWithoutScheme(state, allProjects);
  return { projectsWithoutScheme };
});

resolver.define('adminSaveScheme', async (req) => {
  await assertJiraAdministrator();
  const { id, name, typeNames, defaultPanelLinkType } = req.payload || {};
  const title = (name || '').trim();
  if (!title) throw new Error('Scheme name is required.');
  const issueLinkTypes = await fetchIssueLinkTypes();
  const validatedTypes = await validateSchemeTypeNames(typeNames, issueLinkTypes);
  const normalizedDefault = normalizeSchemeDefaultPanelLinkType(
    defaultPanelLinkType,
    validatedTypes,
    issueLinkTypes
  );

  const state = await loadSchemeState();
  if (id) {
    const idx = state.schemes.findIndex((s) => s.id === id);
    if (idx === -1) throw new Error('Scheme not found.');
    state.schemes[idx] = {
      ...state.schemes[idx],
      name: title,
      typeNames: validatedTypes,
      defaultPanelLinkType: normalizedDefault,
    };
  } else {
    state.schemes.push({
      id: randomUUID(),
      name: title,
      typeNames: validatedTypes,
      defaultPanelLinkType: normalizedDefault,
    });
  }
  await saveSchemeState(state);
  return { schemes: state.schemes };
});

resolver.define('adminDeleteScheme', async (req) => {
  await assertJiraAdministrator();
  const { id } = req.payload || {};
  if (!id) throw new Error('Scheme id is required.');
  const state = await loadSchemeState();
  state.schemes = state.schemes.filter((s) => s.id !== id);
  const nextMap = { ...state.projectToSchemeId };
  for (const [pk, sid] of Object.entries(nextMap)) {
    if (sid === id) delete nextMap[pk];
  }
  if (state.defaultSchemeId === id) {
    state.defaultSchemeId = null;
  }
  state.projectToSchemeId = nextMap;
  await saveSchemeState(state);
  return {
    schemes: state.schemes,
    projectToSchemeId: state.projectToSchemeId,
    defaultSchemeId: state.defaultSchemeId,
  };
});

resolver.define('adminSetDefaultScheme', async (req) => {
  await assertJiraAdministrator();
  const raw = req.payload?.schemeId;
  const state = await loadSchemeState();
  if (raw == null || raw === '') {
    state.defaultSchemeId = null;
  } else {
    const id = String(raw).trim();
    if (!state.schemes.some((s) => s.id === id)) {
      throw new Error('Unknown scheme.');
    }
    state.defaultSchemeId = id;
  }
  await saveSchemeState(state);
  return { defaultSchemeId: state.defaultSchemeId };
});

resolver.define('adminApplySchemeToProjects', async (req) => {
  await assertJiraAdministrator();
  const { schemeId, projectKeys, projectKeysToRemove } = req.payload || {};
  if (!schemeId) throw new Error('schemeId is required.');
  const keys = Array.isArray(projectKeys) ? projectKeys : [];
  const removeKeys = Array.isArray(projectKeysToRemove) ? projectKeysToRemove : [];
  if (keys.length === 0 && removeKeys.length === 0) {
    throw new Error('No projects to assign or remove.');
  }
  const state = await loadSchemeState();
  if (!state.schemes.some((s) => s.id === schemeId)) {
    throw new Error('Unknown scheme.');
  }
  const nextMap = { ...state.projectToSchemeId };
  for (const raw of keys) {
    const pk = String(raw || '').trim();
    if (!pk) continue;
    nextMap[pk] = schemeId;
  }
  for (const raw of removeKeys) {
    const pk = String(raw || '').trim();
    if (!pk) continue;
    if (nextMap[pk] === schemeId) {
      delete nextMap[pk];
    }
  }
  state.projectToSchemeId = nextMap;
  await saveSchemeState(state);
  return { projectToSchemeId: state.projectToSchemeId };
});

resolver.define('adminSearchProjects', async (req) => {
  await assertJiraAdministrator();
  const q = (req.payload?.query || '').trim();
  if (q.length < 2) return [];
  const response = await api.asUser().requestJira(
    route`/rest/api/3/project/search?query=${q}&maxResults=25`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Project search failed: ${response.status} ${text}`);
  }
  const data = await response.json();
  const values = data.values || [];
  return values.map((p) => ({
    key: p.key,
    name: p.name || p.key,
    id: p.id,
  }));
});

export const handler = resolver.getDefinitions();
