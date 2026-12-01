import { SubTabs } from '../../components/Fields.jsx';
import CallsReport from './CallsReport.jsx';
import TechReport from './TechReport.jsx';

// Reports: Calls and Jobs & Sales. (The Reviews report is under Reviews, and
// Missing entries under Jobs & Sales.) A sub-tab remembered from before that
// move opens Calls.
export default function ReportsPage({ sub, setSub, callsDrilldown, setCallsDrilldown, techDrilldown, setTechDrilldown, jumpToJN, jumpToJobId }) {
  const current = sub === 'tech' ? 'tech' : 'calls';
  return (
    <div data-unsaved-ignore>
      <SubTabs
        value={current}
        onChange={setSub}
        tabs={[
          ['calls', 'Calls'],
          ['tech', 'Jobs & Sales'],
        ]}
      />
      {current === 'calls' && <CallsReport jumpToJN={jumpToJN} drilldown={callsDrilldown} setDrilldown={setCallsDrilldown} />}
      {current === 'tech' && <TechReport jumpToJN={jumpToJN} jumpToJobId={jumpToJobId} drilldown={techDrilldown} setDrilldown={setTechDrilldown} />}
    </div>
  );
}
