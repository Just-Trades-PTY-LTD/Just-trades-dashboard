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

export default function SettingsPage({ sub, setSub, isAdmin }) {
  const { refresh } = useSettings();

  if (!isAdmin) {
    return <div className="panel empty-state">Settings are managed by an administrator. Ask an admin if a list needs a new option.</div>;
  }

  return (
    <div>
      <SubTabs
        value={sub}
        onChange={setSub}
        tabs={[
          ['lists', 'Lists'],
          ['suburbs', 'Suburbs'],
          ['users', 'Staff accounts'],
          ['data', 'Data'],
          ['activity', 'Activity history'],
          ['data-health', 'Data health'],
          ['aroflo-mappings', 'AroFlo task types'],
          ['aroflo-lead-sources', 'AroFlo lead sources'],
          ['aroflo-test', 'AroFlo test'],
        ]}
      />
      {sub === 'lists' && <Lists />}
      {sub === 'suburbs' && <Suburbs refreshCount={refresh} />}
      {sub === 'users' && <Users />}
      {sub === 'data' && <DataPanel />}
      {sub === 'activity' && <Activity />}
      {sub === 'data-health' && <DataHealth />}
      {sub === 'aroflo-mappings' && <ArofloMappings />}
      {sub === 'aroflo-lead-sources' && <ArofloLeadSources />}
      {sub === 'aroflo-test' && <ArofloTest />}
    </div>
  );
}
