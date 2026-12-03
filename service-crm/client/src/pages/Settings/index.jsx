import { useSettings } from '../../lib/SettingsContext.jsx';
import { SubTabs } from '../../components/Fields.jsx';
import Lists from './Lists.jsx';
import Suburbs from './Suburbs.jsx';
import Users from './Users.jsx';
import DataPanel from './DataPanel.jsx';
import Activity from './Activity.jsx';
import ArofloTest from './ArofloTest.jsx';
import ArofloMappings from './ArofloMappings.jsx';
import ArofloLeadSources from './ArofloLeadSources.jsx';
import DataHealth from './DataHealth.jsx';

const SETTINGS_GROUPS = [
  { id: 'g-lists', label: 'Lists & suburbs', pages: [['lists', 'Lists'], ['suburbs', 'Suburbs']] },
  { id: 'g-accounts', label: 'Staff accounts', pages: [['users', 'Staff accounts']] },
  {
    id: 'g-data',
    label: 'Data',
    pages: [
      ['data', 'Data & backup'],
      ['activity', 'Activity history'],
      ['data-health', 'Data health'],
    ],
  },
  {
    id: 'g-aroflo',
    label: 'AroFlo',
    pages: [
      ['aroflo-mappings', 'Task types'],
      ['aroflo-lead-sources', 'Lead sources'],
      ['aroflo-test', 'Test'],
    ],
  },
];

export default function SettingsPage({ sub, setSub, isAdmin, jumpToJN }) {
  const { refresh } = useSettings();

  if (!isAdmin) {
    return <div className="panel empty-state">Settings are managed by an administrator. Ask an admin if a list needs a new option.</div>;
  }

  // Nine pages in four groups. `sub` is still the page id, so links and the
  // browser Back button work as before; the group is worked out from it.
  const group = SETTINGS_GROUPS.find((g) => g.pages.some(([id]) => id === sub)) || SETTINGS_GROUPS[0];
  const page = group.pages.some(([id]) => id === sub) ? sub : group.pages[0][0];

  return (
    <div>
      <SubTabs value={group.id} onChange={(id) => setSub(SETTINGS_GROUPS.find((g) => g.id === id).pages[0][0])} tabs={SETTINGS_GROUPS.map((g) => [g.id, g.label])} />
      {group.pages.length > 1 && (
        <div className="subtabs subtabs-second" data-testid="settings-pages">
          {group.pages.map(([id, label]) => (
            <button key={id} className={`subtab ${page === id ? 'active' : ''}`} onClick={() => setSub(id)} type="button">
              {label}
            </button>
          ))}
        </div>
      )}
      {page === 'lists' && <Lists />}
      {page === 'suburbs' && <Suburbs refreshCount={refresh} />}
      {page === 'users' && <Users />}
      {page === 'data' && <DataPanel />}
      {page === 'activity' && <Activity />}
      {page === 'data-health' && <DataHealth jumpToJN={jumpToJN} />}
      {page === 'aroflo-mappings' && <ArofloMappings />}
      {page === 'aroflo-lead-sources' && <ArofloLeadSources />}
      {page === 'aroflo-test' && <ArofloTest />}
    </div>
  );
}
