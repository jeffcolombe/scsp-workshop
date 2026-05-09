import gzip, json
from collections import defaultdict

edges = []
adj = defaultdict(set)

with gzip.open('facebook_combined.txt.gz', 'rt') as f:
    for line in f:
        line = line.strip()
        if line and not line.startswith('#'):
            a, b = map(int, line.split())
            edges.append([a, b])
            adj[a].add(b)
            adj[b].add(a)

all_nodes = sorted(adj.keys())
nodes = [{'id': n, 'degree': len(adj[n])} for n in all_nodes]
degrees = [n['degree'] for n in nodes]
N, E = len(nodes), len(edges)

data = {
    'nodes': nodes,
    'links': edges,
    'stats': {
        'nodeCount': N,
        'edgeCount': E,
        'avgDegree': round(2 * E / N, 2),
        'maxDegree': max(degrees),
        'minDegree': min(degrees),
        'density': round(2 * E / (N * (N - 1)) * 100, 4),
    }
}

with open('graph_data.json', 'w') as f:
    json.dump(data, f, separators=(',', ':'))

print(f'Wrote {N} nodes, {E} edges → graph_data.json')
print(f'Avg degree: {data["stats"]["avgDegree"]}, Max: {data["stats"]["maxDegree"]}')
