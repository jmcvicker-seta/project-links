import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import ForgeReconciler, {
  Text,
  Button,
  Select,
  Stack,
  Inline,
  Spinner,
  Box,
  Heading,
  SectionMessage,
  Textfield,
  Checkbox,
  CheckboxGroup,
  DynamicTable,
  FormSection,
  EmptyState,
  LinkButton,
  HelperMessage,
  List,
  ListItem,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { invokeWithBridgeRetry } from './forge-bridge-utils.js';

const SEARCH_DEBOUNCE_MS = 300;

const fullWidth = xcss({ width: '100%', maxWidth: '100%', minWidth: 0 });

/** Vertical-align for DynamicTable cells (HTML `valign` on td/th). */
const cellTop = { valign: 'top' };

const editPanelStyle = xcss({
  padding: 'space.250',
  borderRadius: 'border.radius.200',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  backgroundColor: 'elevation.surface.raised',
});

/** Project keys assigned to a scheme (from projectToSchemeId map). */
function projectKeysForScheme(schemeId, projectToSchemeId) {
  if (!schemeId || !projectToSchemeId) return [];
  return Object.entries(projectToSchemeId)
    .filter(([, sid]) => sid === schemeId)
    .map(([pk]) => pk)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Explain how a project’s stored assignment relates to the scheme selected in the dropdown.
 */
function getProjectAssociationStatus(
  projectKey,
  assignSchemeId,
  projectToSchemeId,
  schemeById,
  defaultSchemeId
) {
  const sid = projectToSchemeId?.[projectKey];
  if (!sid) {
    if (defaultSchemeId && schemeById[defaultSchemeId]) {
      return `Using default scheme: ${schemeById[defaultSchemeId].name}`;
    }
    return 'No scheme assigned yet';
  }
  const name = schemeById[sid]?.name || sid;
  if (!assignSchemeId) {
    return `Currently assigned to: ${name}`;
  }
  if (sid === assignSchemeId) {
    return ``;
  }
  return `Currently assigned to a different scheme: ${name}`;
}

/**
 * Checkbox state for associate flow: explicit user toggles override; otherwise projects already on the
 * selected scheme appear checked.
 */
function getEffectiveAssignChecked(projectKey, assignSchemeId, projectToSchemeId, selectedProjectKeys) {
  if (Object.prototype.hasOwnProperty.call(selectedProjectKeys, projectKey)) {
    return selectedProjectKeys[projectKey];
  }
  return !!(assignSchemeId && projectToSchemeId?.[projectKey] === assignSchemeId);
}

/** Expand legacy scheme entries (`Blocks`) into direction tokens for the checkbox form. */
function migrateSchemeTypeNamesForForm(typeNames, issueLinkTypes) {
  const byName = Object.fromEntries((issueLinkTypes || []).map((t) => [t.name, t]));
  const seen = new Set();
  const out = [];
  const push = (tok) => {
    if (seen.has(tok)) return;
    seen.add(tok);
    out.push(tok);
  };
  for (const raw of typeNames || []) {
    if (typeof raw !== 'string') continue;
    const pipe = raw.indexOf('|');
    if (pipe === -1) {
      const t = byName[raw];
      if (!t) continue;
      if (t.inward === t.outward) push(raw);
      else {
        push(`${raw}|outward`);
        push(`${raw}|inward`);
      }
    } else {
      push(raw);
    }
  }
  return out;
}

/** Readable label for a stored scheme token in the table. */
function formatSchemeTypeTokenDisplay(token, issueLinkTypes) {
  const byName = Object.fromEntries((issueLinkTypes || []).map((t) => [t.name, t]));
  const pipe = token.indexOf('|');
  if (pipe === -1) {
    const t = byName[token];
    if (!t) return token;
    if (t.inward === t.outward) return `${t.name} — ${t.outward}`;
    return `${t.name} — ${t.outward} / ${t.inward}`;
  }
  const base = token.slice(0, pipe);
  const dir = token.slice(pipe + 1);
  const t = byName[base];
  if (!t) return token;
  const phrase = dir === 'outward' ? t.outward : t.inward;
  return `${base} — ${phrase}`;
}

const AdminApp = () => {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [issueLinkTypes, setIssueLinkTypes] = useState([]);
  const [schemes, setSchemes] = useState([]);
  const [projectToSchemeId, setProjectToSchemeId] = useState({});
  const [defaultSchemeId, setDefaultSchemeId] = useState('');
  const [defaultSchemeSaving, setDefaultSchemeSaving] = useState(false);
  const [projectsWithoutScheme, setProjectsWithoutScheme] = useState([]);
  const [projectsWithoutSchemeLoading, setProjectsWithoutSchemeLoading] = useState(false);

  const [formMode, setFormMode] = useState('idle');
  const [editingId, setEditingId] = useState(null);
  const [schemeName, setSchemeName] = useState('');
  const [selectedTypeNames, setSelectedTypeNames] = useState([]);
  /** Panel token (`name` or `name|outward` / `name|inward`); empty = first alphabetical in issue panel. */
  const [schemeDefaultPanelLinkType, setSchemeDefaultPanelLinkType] = useState('');

  const [assignSchemeId, setAssignSchemeId] = useState('');
  const [assignSearchQuery, setAssignSearchQuery] = useState('');
  const [assignSearchResults, setAssignSearchResults] = useState([]);
  const [assignSearching, setAssignSearching] = useState(false);
  const [selectedProjectKeys, setSelectedProjectKeys] = useState({});
  const [applyBusy, setApplyBusy] = useState(false);
  const [formBusy, setFormBusy] = useState(false);
  const debounceRef = useRef(null);
  /** Bumps when a new initial load starts so stale async work does not leave loading stuck (Strict Mode / HMR). */
  const initialLoadIdRef = useRef(0);

  const reloadProjectsWithoutScheme = useCallback(async () => {
    try {
      const data = await invoke('adminListProjectsWithoutScheme');
      setProjectsWithoutScheme(data.projectsWithoutScheme || []);
    } catch {
      setProjectsWithoutScheme([]);
    } finally {
      setProjectsWithoutSchemeLoading(false);
    }
  }, []);

  /** Core admin data first; project list loads asynchronously (avoids Forge “Window did not load” timeouts). */
  const reload = useCallback(async () => {
    const data = await invokeWithBridgeRetry(() => invoke('adminLoad'));
    setIssueLinkTypes(data.issueLinkTypes || []);
    setSchemes(data.schemes || []);
    setProjectToSchemeId(data.projectToSchemeId || {});
    setDefaultSchemeId(data.defaultSchemeId || '');
    setProjectsWithoutSchemeLoading(true);
    void reloadProjectsWithoutScheme();
  }, [reloadProjectsWithoutScheme]);

  useEffect(() => {
    const loadId = ++initialLoadIdRef.current;
    setLoadError(null);
    setLoading(true);
    (async () => {
      try {
        await reload();
        if (initialLoadIdRef.current !== loadId) return;
      } catch (e) {
        if (initialLoadIdRef.current === loadId) {
          setLoadError(e.message || String(e));
        }
      } finally {
        if (initialLoadIdRef.current === loadId) {
          setLoading(false);
        }
      }
    })();
  }, [reload]);

  const openCreate = () => {
    setFormMode('create');
    setEditingId(null);
    setSchemeName('');
    setSelectedTypeNames([]);
    setSchemeDefaultPanelLinkType('');
  };

  const openEdit = (scheme) => {
    setFormMode('edit');
    setEditingId(scheme.id);
    setSchemeName(scheme.name || '');
    const tokens = migrateSchemeTypeNamesForForm(scheme.typeNames || [], issueLinkTypes);
    setSelectedTypeNames(tokens);
    const d = scheme.defaultPanelLinkType;
    setSchemeDefaultPanelLinkType(
      typeof d === 'string' && d.trim() && tokens.includes(d.trim()) ? d.trim() : ''
    );
  };

  const closeForm = () => {
    setFormMode('idle');
    setEditingId(null);
    setSchemeName('');
    setSelectedTypeNames([]);
    setSchemeDefaultPanelLinkType('');
  };

  const saveScheme = async () => {
    setFormBusy(true);
    try {
      const res = await invoke('adminSaveScheme', {
        id: formMode === 'edit' ? editingId : undefined,
        name: schemeName,
        typeNames: selectedTypeNames,
        defaultPanelLinkType: schemeDefaultPanelLinkType.trim() || null,
      });
      setSchemes(res.schemes || []);
      closeForm();
    } finally {
      setFormBusy(false);
    }
  };

  const deleteScheme = async (id) => {
    setFormBusy(true);
    try {
      await invoke('adminDeleteScheme', { id });
      await reload();
    } finally {
      setFormBusy(false);
    }
  };

  const runAssignSearch = useCallback(async (query) => {
    const q = (query || '').trim();
    if (q.length < 2) {
      setAssignSearchResults([]);
      return;
    }
    setAssignSearching(true);
    try {
      const rows = await invoke('adminSearchProjects', { query: q });
      setAssignSearchResults(rows || []);
    } catch {
      setAssignSearchResults([]);
    } finally {
      setAssignSearching(false);
    }
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (assignSearchQuery.trim().length < 2) {
      setAssignSearchResults([]);
      setAssignSearching(false);
      return;
    }
    debounceRef.current = setTimeout(() => runAssignSearch(assignSearchQuery), SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [assignSearchQuery, runAssignSearch]);

  useEffect(() => {
    setSelectedProjectKeys({});
  }, [assignSchemeId]);

  const toggleProjectKey = (key) => {
    setSelectedProjectKeys((prev) => {
      const current = getEffectiveAssignChecked(key, assignSchemeId, projectToSchemeId, prev);
      return {
        ...prev,
        [key]: !current,
      };
    });
  };

  const applyScheme = async () => {
    if (!assignSchemeId) return;
    const results = assignSearchResults || [];
    const toAssign = results
      .filter((p) =>
        getEffectiveAssignChecked(p.key, assignSchemeId, projectToSchemeId, selectedProjectKeys)
      )
      .map((p) => p.key);
    const toRemove = results
      .filter((p) => {
        const checked = getEffectiveAssignChecked(
          p.key,
          assignSchemeId,
          projectToSchemeId,
          selectedProjectKeys
        );
        if (checked) return false;
        return projectToSchemeId[p.key] === assignSchemeId;
      })
      .map((p) => p.key);
    if (toAssign.length === 0 && toRemove.length === 0) return;
    setApplyBusy(true);
    try {
      await invoke('adminApplySchemeToProjects', {
        schemeId: assignSchemeId,
        projectKeys: toAssign,
        projectKeysToRemove: toRemove,
      });
      await reload();
      setSelectedProjectKeys({});
      setAssignSearchQuery('');
      setAssignSearchResults([]);
    } finally {
      setApplyBusy(false);
    }
  };

  const checkboxOptions = (issueLinkTypes || []).flatMap((t) => {
    if (t.inward === t.outward) {
      return [{ label: `${t.name} — ${t.outward}`, value: t.name }];
    }
    return [
      { label: `${t.name} — ${t.outward}`, value: `${t.name}|outward` },
      { label: `${t.name} — ${t.inward}`, value: `${t.name}|inward` },
    ];
  });

  const schemeDefaultLinkTypeOptions = useMemo(() => {
    const auto = { label: 'Automatic (first alphabetical)', value: '' };
    const rest = (selectedTypeNames || []).map((tok) => ({
      value: tok,
      label: formatSchemeTypeTokenDisplay(tok, issueLinkTypes),
    }));
    return [auto, ...rest];
  }, [selectedTypeNames, issueLinkTypes]);

  const schemeOptions = (schemes || []).map((s) => ({
    label: s.name,
    value: s.id,
  }));

  const defaultSchemeSelectOptions = useMemo(
    () => [{ label: 'No default', value: '' }, ...schemeOptions],
    [schemeOptions]
  );

  const onDefaultSchemeChange = async (opt) => {
    const id = opt?.value ?? '';
    const previous = defaultSchemeId;
    setDefaultSchemeId(id);
    setDefaultSchemeSaving(true);
    try {
      const res = await invoke('adminSetDefaultScheme', { schemeId: id || null });
      setDefaultSchemeId(res.defaultSchemeId || '');
      setProjectsWithoutSchemeLoading(true);
      void reloadProjectsWithoutScheme();
    } catch {
      setDefaultSchemeId(previous);
    } finally {
      setDefaultSchemeSaving(false);
    }
  };

  const schemeById = useMemo(
    () => Object.fromEntries((schemes || []).map((s) => [s.id, s])),
    [schemes]
  );

  const schemeTableHead = useMemo(
    () => ({
      cells: [
        { key: 'name', content: 'Name', isSortable: false, ...cellTop },
        { key: 'types', content: 'Issue link types', isSortable: false, ...cellTop },
        {
          key: 'panelDefault',
          content: 'Issue panel default',
          isSortable: false,
          ...cellTop,
        },
        { key: 'projects', content: 'Projects', isSortable: false, ...cellTop },
        { key: 'actions', content: 'Operations', isSortable: false, ...cellTop },
      ],
    }),
    []
  );

  const schemeTableRows = useMemo(() => {
    return (schemes || []).map((s) => {
      const assignedKeys = projectKeysForScheme(s.id, projectToSchemeId);
      return {
        key: s.id,
        cells: [
          {
            key: `${s.id}-name`,
            ...cellTop,
            content: (
              <Stack space="space.050">
                <Text weight="bold">{s.name}</Text>
                {defaultSchemeId === s.id ? (
                  <Text size="small" color="color.text.subtle">
                    Default for projects without an explicit assignment
                  </Text>
                ) : null}
              </Stack>
            ),
          },
          {
            key: `${s.id}-types`,
            ...cellTop,
            content:
              (s.typeNames || []).length === 0 ? (
                <Text color="color.text.subtle">—</Text>
              ) : (
                <List>
                  {(s.typeNames || []).map((name) => (
                    <ListItem key={`${s.id}-type-${name}`}>
                      <Text size="small" color="color.text.subtle">
                        {formatSchemeTypeTokenDisplay(name, issueLinkTypes)}
                      </Text>
                    </ListItem>
                  ))}
                </List>
              ),
          },
          {
            key: `${s.id}-panel-default`,
            ...cellTop,
            content:
              s.defaultPanelLinkType && String(s.defaultPanelLinkType).trim() ? (
                <Text size="small" color="color.text.subtle">
                  {formatSchemeTypeTokenDisplay(String(s.defaultPanelLinkType).trim(), issueLinkTypes)}
                </Text>
              ) : (
                <Text size="small" color="color.text.subtle">
                  Automatic
                </Text>
              ),
          },
          {
            key: `${s.id}-projects`,
            ...cellTop,
            content: <List>{assignedKeys.map((key) => <ListItem key={key}><Text size="small" color="color.text.subtle">{key}</Text></ListItem>)}</List>,
          },
          {
            key: `${s.id}-actions`,
            ...cellTop,
            content: (
              <Inline space="space.100">
                <LinkButton appearance="link" onClick={() => openEdit(s)} isDisabled={formBusy}>
                  Edit
                </LinkButton>
                <LinkButton appearance="link" onClick={() => deleteScheme(s.id)} isDisabled={formBusy}>
                  Delete
                </LinkButton>
              </Inline>
            ),
          },
        ],
      };
    });
  }, [schemes, projectToSchemeId, defaultSchemeId, formBusy, issueLinkTypes]);

  if (loading) {
    return <Spinner />;
  }

  if (loadError) {
    return (
      <Stack space="space.200">
        <SectionMessage appearance="error" title="Access denied or error">
          <Text>{loadError}</Text>
        </SectionMessage>
      </Stack>
    );
  }

  return (
    <Box xcss={fullWidth}>
      <Stack space="space.250">
        <Stack space="space.100">
          <Text color="color.text.subtle">{`Manage issue link types for the Project Links issue panel. Each project uses one scheme (either assigned below or the default). These schemes control which issue link relationships are available in the Project Links panel.`}</Text>
        </Stack>

        <SectionMessage appearance="information" title="How it works">
          <Text>
            A project shows link types from its explicitly assigned scheme, or from the default scheme when you have not
            assigned one. Projects with neither still see no link types until you set a default or associate a scheme.
          </Text>
        </SectionMessage>

        <FormSection
          title="Default scheme"
          description="Unassigned projects use this scheme in the issue panel. Explicit project assignments always override the default."
        >
          <Inline space="space.150" alignBlock="end">
            <Box xcss={xcss({ width: '40%', maxWidth: '40%', minWidth: 0 })}>
              <Select
                label="Default scheme for unassigned projects"
                name="defaultScheme"
                options={defaultSchemeSelectOptions}
                placeholder="No default"
                value={
                  defaultSchemeSelectOptions.find((o) => o.value === defaultSchemeId) ||
                  defaultSchemeSelectOptions[0]
                }
                onChange={(opt) => void onDefaultSchemeChange(opt)}
                isDisabled={defaultSchemeSaving || (schemes || []).length === 0}
              />
            </Box>
            {defaultSchemeSaving ? <Text color="color.text.subtle">Saving…</Text> : null}
          </Inline>
        </FormSection>

        {formMode !== 'idle' && (
          <Box xcss={editPanelStyle}>
            <Stack space="space.200">
              <Heading size="small">{formMode === 'create' ? 'Add scheme' : 'Edit scheme'}</Heading>
              <HelperMessage>
                {formMode === 'create'
                  ? 'Give the scheme a name and select which issue link types appear in the panel for associated projects.'
                  : 'Update the scheme name or the link types included in this scheme.'}
              </HelperMessage>
              <Textfield
                label="Name"
                name="schemeName"
                value={schemeName}
                onChange={(e) => setSchemeName(e.target.value)}
              />
              <Stack space="space.100">
                <Text weight="bold">Issue link types</Text>
                <CheckboxGroup
                  name="linkTypes"
                  options={checkboxOptions}
                  value={selectedTypeNames}
                  onChange={(values) => {
                    setSelectedTypeNames(values);
                    setSchemeDefaultPanelLinkType((prev) =>
                      prev && values.includes(prev) ? prev : ''
                    );
                  }}
                />
              </Stack>
              <Box xcss={xcss({ maxWidth: '100%', minWidth: 0 })}>
                <Select
                  label="Default link type in issue panel"
                  name="schemeDefaultPanelLinkType"
                  options={schemeDefaultLinkTypeOptions}
                  placeholder="Automatic"
                  isDisabled={selectedTypeNames.length === 0}
                  value={
                    schemeDefaultLinkTypeOptions.find(
                      (o) => o.value === schemeDefaultPanelLinkType
                    ) || schemeDefaultLinkTypeOptions[0]
                  }
                  onChange={(opt) => setSchemeDefaultPanelLinkType(opt?.value ?? '')}
                />
                <HelperMessage>
                  Pre-selected value when users open Project Links on an issue. “Automatic” uses the first option in the
                  panel (alphabetical by label).
                </HelperMessage>
              </Box>
              <Inline space="space.100">
                <Button appearance="primary" isDisabled={formBusy} onClick={saveScheme}>
                  Save
                </Button>
                <Button appearance="subtle" isDisabled={formBusy} onClick={closeForm}>
                  Cancel
                </Button>
              </Inline>
            </Stack>
          </Box>
        )}

        <FormSection>
          <Stack space="space.200">
            <Inline spread="space-between" alignBlock="center">
              <Heading size="medium">All schemes</Heading>
              {formMode === 'idle' && (
                <Button appearance="primary" onClick={openCreate}>
                  Add scheme
                </Button>
              )}
            </Inline>

            <DynamicTable
              head={schemeTableHead}
              rows={schemeTableRows.length > 0 ? schemeTableRows : []}
              emptyView={
                <EmptyState
                  header="No schemes"
                  headingLevel={3}
                  description="Create a scheme to choose which issue link types appear in the Project Links panel, then associate it with projects."
                  primaryAction={
                    <Button appearance="primary" onClick={openCreate}>
                      Add scheme
                    </Button>
                  }
                />
              }
              isFixedSize={false}
            />
          </Stack>
        </FormSection>

        <FormSection
          title="Associate schemes with projects"
          description="Search for schemes and projects to assign a scheme. Selected projects use that scheme’s link types in the issue panel."
          >
          <Inline space="space.200">
            <Box xcss={xcss({ width: '40%', maxWidth: '40%', minWidth: 0 })}>
              <Select
                label="Scheme"
                name="assignScheme"
                options={schemeOptions}
                placeholder="Select a scheme"
                value={schemeOptions.find((o) => o.value === assignSchemeId) || null}
                onChange={(opt) => setAssignSchemeId(opt?.value ?? '')}
              />
            </Box>
            <Box xcss={xcss({ width: '40%', maxWidth: '40%', minWidth: 0 })}>
              <Stack space="space.050">
                <Textfield
                  label="Search projects"
                  name="projectSearch"
                  placeholder="Type at least 2 characters…"
                  value={assignSearchQuery}
                  onChange={(e) => setAssignSearchQuery(e.target.value)}
                />
                <HelperMessage>
                  Tick projects to assign the selected scheme; untick to remove this scheme from a project that
                  already uses it. Search results show current assignments—associating applies your tick and untick
                  choices.
                </HelperMessage>
                {assignSearching && <Text color="color.text.subtle">Searching…</Text>}
                <Stack space="space.100">
                  {(assignSearchResults || []).map((p) => {
                    const status = getProjectAssociationStatus(
                      p.key,
                      assignSchemeId,
                      projectToSchemeId,
                      schemeById,
                      defaultSchemeId
                    );
                    return (
                      <Stack key={p.key} space="space.050">
                        <Checkbox
                          name={`pick-${p.key}`}
                          label={`${p.key} — ${p.name}`}
                          isChecked={getEffectiveAssignChecked(
                            p.key,
                            assignSchemeId,
                            projectToSchemeId,
                            selectedProjectKeys
                          )}
                          onChange={() => toggleProjectKey(p.key)}
                        />
                        <Box xcss={xcss({ paddingInlineStart: 'space.300' })}>
                          <Text size="small" color="color.text.subtle">
                            {status}
                          </Text>
                        </Box>
                      </Stack>
                    );
                  })}
                </Stack>
              </Stack>
            </Box>
            <Button
              appearance="primary"
              isDisabled={
                applyBusy ||
                !assignSchemeId ||
                !(assignSearchResults || []).some((p) => {
                  const checked = getEffectiveAssignChecked(
                    p.key,
                    assignSchemeId,
                    projectToSchemeId,
                    selectedProjectKeys
                  );
                  if (checked) return true;
                  return projectToSchemeId[p.key] === assignSchemeId;
                })
              }
              onClick={applyScheme}
            >
              {applyBusy ? 'Associating…' : 'Associate'}
            </Button>
          </Inline>
        </FormSection>

      </Stack>
    </Box>
  );
};

ForgeReconciler.render(<AdminApp />);
