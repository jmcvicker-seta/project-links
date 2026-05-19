import React, { useEffect, useState, useCallback, useRef } from 'react';
import ForgeReconciler, {
  Text,
  Button,
  Select,
  Form,
  Stack,
  Inline,
  Spinner,
  Box,
  SectionMessage,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { invokeWithBridgeRetry } from './forge-bridge-utils.js';

const SEARCH_DEBOUNCE_MS = 300;

function pickInitialLinkType(types, defaultLinkTypeName) {
  if (!types?.length) return '';
  if (defaultLinkTypeName && types.some((t) => t.name === defaultLinkTypeName)) {
    return defaultLinkTypeName;
  }
  return types[0]?.name ?? '';
}

const App = () => {
  const [linkTypes, setLinkTypes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selectedType, setSelectedType] = useState('');
  const [selectedIssue, setSelectedIssue] = useState(null); // { key, summary }
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [auditNotice, setAuditNotice] = useState(null);
  const debounceRef = useRef(null);
  const initialLoadIdRef = useRef(0);

  const load = useCallback(async () => {
    const loadId = ++initialLoadIdRef.current;
    setError(null);
    setLoading(true);
    try {
      const data = await invokeWithBridgeRetry(() => invoke('issuePanelLoad'));
      if (initialLoadIdRef.current !== loadId) return;
      const types = data.linkTypes || [];
      setLinkTypes(types);
      setSelectedType((prev) =>
        types.length && !prev ? pickInitialLinkType(types, data.defaultLinkTypeName) : prev
      );
    } catch (e) {
      if (initialLoadIdRef.current === loadId) {
        setError(e.message || String(e));
      }
    } finally {
      if (initialLoadIdRef.current === loadId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const runSearch = useCallback(async (query) => {
    const q = (query || '').trim();
    if (q.length < 2) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const issues = await invoke('searchIssues', { query: q });
      setSearchResults(issues || []);
    } catch (e) {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (searchQuery.trim().length < 2) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    debounceRef.current = setTimeout(() => runSearch(searchQuery), SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [searchQuery, runSearch]);

  const issueOptions = (() => {
    const fromResults = searchResults.map((issue) => ({
      value: issue.key,
      label: issue.summary ? `${issue.key} — ${issue.summary}` : issue.key,
    }));
    if (selectedIssue && !fromResults.some((o) => o.value === selectedIssue.key)) {
      return [
        {
          value: selectedIssue.key,
          label: selectedIssue.summary ? `${selectedIssue.key} — ${selectedIssue.summary}` : selectedIssue.key,
        },
        ...fromResults,
      ];
    }
    return fromResults;
  })();

  const handleCreateLink = async (e) => {
    e?.preventDefault?.();
    const key = selectedIssue?.key ?? '';
    if (!key) {
      setError('Select an issue to link.');
      return;
    }
    setError(null);
    setAuditNotice(null);
    setSubmitting(true);
    try {
      const result = await invoke('createLink', {
        targetIssueKey: key,
        linkTypeName: selectedType || linkTypes[0]?.name,
      });
      if (result && result.auditCommentPosted === false && result.auditCommentError) {
        setAuditNotice(
          `Link created, but History could not record you as the actor (${result.auditCommentError}). Grant Add comments on this project so an audit comment can be added.`
        );
      }
      setSelectedIssue(null);
      setSearchQuery('');
      setSearchResults([]);
      await load();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <Spinner />;
  }

  if (!linkTypes?.length) {
    return (
      <Stack space="space.200">
        <Text style={{ color: error ? '#DE350B' : undefined }}>
          {error ||
            'No link types are configured for this project. A Jira administrator must create a scheme, set a site default, or assign a scheme to this project.'}
        </Text>
      </Stack>
    );
  }

  const typeOptions = (linkTypes || []).map((t) => ({
    value: t.name,
    label: t.label ?? t.name,
  }));

  const issueSelectValue = selectedIssue
    ? {
        value: selectedIssue.key ?? selectedIssue.value,
        label: selectedIssue.summary
          ? `${selectedIssue.key ?? selectedIssue.value} — ${selectedIssue.summary}`
          : String(selectedIssue.key ?? selectedIssue.value),
      }
    : null;

  // Full-width layout: root and form container must stretch to 100% of the issue panel.
  // Using width 100%, maxWidth 100%, flexGrow 1, and display block so the form fills the panel.
  const fullWidthStyle = xcss({
    width: '100%',
    maxWidth: '100%',
    flexGrow: 1,
    display: 'block',
    minWidth: 0,
  });

  return (
    <Box xcss={fullWidthStyle}>
      <Box xcss={xcss({ width: '100%', minWidth: 0 })}>
        <Form onSubmit={handleCreateLink}>
          <Inline space="space.150" grow="fill">
            <Box xcss={xcss({ width: '40%', minWidth: 0 })}>
              <Select
                label="Link type"
                name="linkType"
                value={typeOptions.find((o) => o.value === selectedType) || typeOptions[0]}
                onChange={(option) => setSelectedType(option?.value ?? option?.label ?? '')}
                options={typeOptions}
                placeholder="Choose link type"
              />
            </Box>
            <Box xcss={xcss({ width: '60%', minWidth: 0 })}>
              <Select
                label="Issue"
                name="targetIssue"
                placeholder="Search for an issue..."
                value={issueSelectValue}
                options={issueOptions}
                isSearchable
                isClearable
                isLoading={searching}
                inputValue={searchQuery}
                onInputChange={(input) => setSearchQuery(input || '')}
                onChange={(option) => {
                  if (!option) {
                    setSelectedIssue(null);
                    setSearchQuery('');
                    return;
                  }
                  const found = searchResults.find((r) => r.key === option.value);
                  setSelectedIssue({ key: option.value, summary: found?.summary ?? '' });
                }}
              />
            </Box>
            <Button type="submit" appearance="primary" isDisabled={submitting || !selectedIssue} >
              {submitting ? 'Linking…' : 'Link'}
            </Button>
          </Inline>
        </Form>
      </Box>

      {auditNotice && (
        <SectionMessage appearance="warning" title="Audit comment not posted">
          <Text>{auditNotice}</Text>
        </SectionMessage>
      )}
      {error && <Text style={{ color: '#DE350B' }}>{error}</Text>}
    </Box>
  );
};

ForgeReconciler.render(<App />);
