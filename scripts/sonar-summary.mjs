
import fs from 'fs';

const statusFile = process.argv[2];
const issuesFile = process.argv[3];
const hotspotsFile = process.argv[4];
const measuresFile = process.argv[5];

if (statusFile && fs.existsSync(statusFile)) {
    const data = JSON.parse(fs.readFileSync(statusFile, 'utf-8'));
    console.log(`Quality Gate Status: ${data.projectStatus.status}`);
    data.projectStatus.conditions.forEach(c => {
        console.log(`Condition: ${c.metricKey}, ${c.status}, ${c.actualValue}, ${c.comparator}, ${c.errorThreshold}`);
    });
}

if (issuesFile && fs.existsSync(issuesFile)) {
    const data = JSON.parse(fs.readFileSync(issuesFile, 'utf-8'));
    data.issues.slice(0, 50).forEach(i => {
        console.log(`Issue: ${i.severity}, ${i.rule}, ${i.component}, ${i.line || 'N/A'}, ${i.message}`);
    });
}

if (hotspotsFile && fs.existsSync(hotspotsFile)) {
    const data = JSON.parse(fs.readFileSync(hotspotsFile, 'utf-8'));
    data.hotspots.forEach(h => {
        console.log(`Hotspot: ${h.rule.key}, ${h.component}, ${h.line || 'N/A'}, ${h.message}`);
    });
}

if (measuresFile && fs.existsSync(measuresFile)) {
    const data = JSON.parse(fs.readFileSync(measuresFile, 'utf-8'));
    data.component.measures.forEach(m => {
        const val = m.value !== undefined ? m.value : m.period?.value;
        console.log(`Measure: ${m.metric}, ${val}`);
    });
}
