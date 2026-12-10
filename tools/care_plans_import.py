#!/usr/bin/env python3
"""Read the state care plan files exported from eMOMED ("<NAME> (DCN n) Care Plan MMDDYYYY - MMDDYYYY.xlsx")
into the shape the My Month page uses (agency_data 'statePlans'). 2026-12-10, Samantha: "find one of the
authorizations where it has how many times per week and for how many minutes per time and the exact name of
the task" then "Yes, build it".

File layout (one sheet): A1 = "NAME (DCN: n) Care Plan: MM/DD/YYYY - MM/DD/YYYY", row 2 = headers
(Total Units | Task Type | Minutes Per Day | Days Per Week | Units Per Day | Units Per Month | Units Per Year |
Minutes Per Month), then one row per task. Column A is the total units of the SERVICE that task belongs to,
so rows group by it. Every group with minute tasks is attendant work under its own authorization (personal care,
advanced personal care, ILW), so each becomes a section with its own units. Case Management, FMS, Supplies,
Delivered Meals and nurse visits are not attendant work and are left out. A plan written in In-Home Services
task names ("Med Rel HC Tasks", "Dietary") is not a CDS plan and is skipped.

Usage: python3 -I tools/care_plans_import.py roster.json file1.xlsx file2.xlsx ... > statePlans.json
roster.json = [{"id": "...", "name": "First Last"}] (the hub's consumers). Prints the match report on stderr.
Standard library only. No em dashes in anything a person reads.
"""
import sys, json, re, zipfile, datetime, xml.etree.ElementTree as ET

M = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
NOT_ATTENDANT = re.compile(r'^(case management|fms|supplies|delivered meals|general health evaluation)$', re.I)

def rows(path):
    z = zipfile.ZipFile(path)
    ss = []
    if 'xl/sharedStrings.xml' in z.namelist():
        ss = [''.join(t.text or '' for t in si.iter(M + 't')) for si in ET.fromstring(z.read('xl/sharedStrings.xml')).iter(M + 'si')]
    out = []
    for r in ET.fromstring(z.read('xl/worksheets/sheet1.xml')).iter(M + 'row'):
        d = {}
        for c in r.findall(M + 'c'):
            col = re.sub(r'\d', '', c.get('r')); v = c.find(M + 'v')
            if v is not None:
                d[col] = (ss[int(v.text)] if c.get('t') == 's' else v.text).strip()
            elif c.find(M + 'is') is not None:
                d[col] = ''.join(x.text or '' for x in c.find(M + 'is').iter(M + 't')).strip()
        out.append(d)
    return out

def num(s):
    try: return float(s)
    except (TypeError, ValueError): return None

def iso(mdy):
    m, d, y = mdy.split('/'); return '%s-%02d-%02d' % (y, int(m), int(d))

def key(name):
    return ' '.join(sorted(re.sub(r"[^a-z\s'-]", ' ', name.lower()).split()))

def read_plan(path):
    R = rows(path)
    title = R[0].get('A', '')
    m = re.match(r'^(.*?)\s*\(DCN:\s*(\d+)\)\s*Care Plan:\s*(\d{1,2}/\d{1,2}/\d{4})\s*-\s*(\d{1,2}/\d{1,2}/\d{4})', title)
    if not m: raise ValueError('not an eMOMED care plan: ' + title[:80])
    h = R[1]
    if h.get('B') != 'Task Type' or h.get('C') != 'Minutes Per Day' or h.get('D') != 'Days Per Week':
        raise ValueError('unexpected headers: ' + json.dumps(h))
    groups = {}
    for r in R[2:]:
        name = r.get('B')
        if not name or NOT_ATTENDANT.match(name.strip()): continue
        units = num(re.sub(r'[^\d.]', '', r.get('A', '')))
        mins, days, per_month = num(r.get('C')), num(r.get('D')), num(r.get('F'))
        if mins and days:
            t = {'name': name, 'mins': int(mins), 'perWeek': int(days)}
        elif per_month:
            t = {'name': name, 'unitsMonth': int(per_month)}
        else:
            continue
        groups.setdefault(units, []).append(t)
    if any(re.match(r'^(med rel hc tasks|dietary)\b', t['name'], re.I) for ts in groups.values() for t in ts):
        raise ValueError('In-Home Services task names, not a CDS plan')
    with_minutes = sorted([u for u, ts in groups.items() if u and any('mins' in t for t in ts)], reverse=True)
    if not with_minutes: raise ValueError('no tasks with minutes')
    order = lambda t: ('mins' not in t, -(t.get('perWeek') or 0), t['name'])
    sections = [{'units': int(u), 'tasks': sorted(groups[u], key=order)} for u in with_minutes]
    return {'name': m.group(1).strip().title(), 'dcn': m.group(2), 'start': iso(m.group(3)), 'end': iso(m.group(4)),
            'units': sum(x['units'] for x in sections), 'sections': sections, 'file': path.split('/')[-1]}

def main():
    roster = json.load(open(sys.argv[1]))
    by = {}
    for c in roster: by.setdefault(key(c['name']), c)
    plans, report = {}, []
    for p in sys.argv[2:]:
        try:
            plan = read_plan(p)
        except Exception as e:
            report.append('SKIP %s: %s' % (p.split('/')[-1], e)); continue
        k = key(plan['name'])
        c = by.get(k)
        if not c:   # a short first name (Joe for Joseph): same last name and first letter, only one such person
            last, first = plan['name'].split()[-1].lower(), plan['name'][0].lower()
            hits = [x for x in roster if x['name'].split()[-1].lower() == last and x['name'][0].lower() == first]
            c = hits[0] if len(hits) == 1 else None
        if not c:
            report.append('NO MATCH %s' % plan['name']); continue
        old = plans.get(c['id'])
        if old and old['end'] >= plan['end']:
            report.append('older copy left out: %s' % plan['file']); continue
        plan['consumer'] = c['name']
        plans[c['id']] = plan
        report.append('%s -> %s: %d units (%s), %d tasks, %s to %s' % (plan['file'], c['name'], plan['units'],
                      ' + '.join(str(x['units']) for x in plan['sections']), sum(len(x['tasks']) for x in plan['sections']), plan['start'], plan['end']))
    print('\n'.join(report), file=sys.stderr)
    json.dump({'at': datetime.datetime.utcnow().strftime('%Y-%m-%dT%H:%M:%SZ'), 'plans': plans}, sys.stdout, indent=1)

if __name__ == '__main__':
    main()
