import { SubTabs } from '../../components/Fields.jsx';
import CallsReport from './CallsReport.jsx';
import TechReport from './TechReport.jsx';
import MarketingReport from './MarketingReport.jsx';
import { useAuth } from '../../auth/AuthContext.jsx';

// Reports: Calls, Jobs & Sales, and Marketing (Admin only). (The Reviews
// report is under Reviews, and Missing entries under Jobs & Sales.) An
// unknown remembered sub-tab opens Calls.
export default function ReportsPage({ sub, setSub, callsDrilldown, setCallsDrilldown, techDrilldown, setTechDrilldown, jumpToJN, jumpToJobId }) {
  const isAdmin = useAuth().user?.role === 'admin';
  const current = sub === 'tech' ? 'tech' : sub === 'marketing' && isAdmin ? 'marketing' : 'calls';
  return (
    <div data-unsaved-ignore>
      <SubTabs
        value={current}
        onChange={setSub}
        tabs={[
          ['calls', 'Calls'],
          ['tech', 'Jobs & Sales'],
          ...(isAdmin ? [['marketing', 'Marketing']] : []),
        ]}
      />
      {current === 'calls' && <CallsReport jumpToJN={jumpToJN} drilldown={callsDrilldown} setDrilldown={setCallsDrilldown} />}
      {current === 'marketing' && <MarketingReport jumpToJN={jumpToJN} jumpToJobId={jumpToJobId} />}
      {current === 'tech' && <TechReport jumpToJN={jumpToJN} jumpToJobId={jumpToJobId} drilldown={techDrilldown} setDrilldown={setTechDrilldown} />}
    </div>
  );
}
