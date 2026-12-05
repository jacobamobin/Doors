-- A bbox lookup on 200k+ places: spatial index so the box is found directly instead of scanning a latitude band.
create index if not exists places_poi_geo_idx on places_poi using gist (point(lng, lat)) where not hidden;
create index if not exists places_poi_rank_idx on places_poi (rank_score desc, confidence desc nulls last) where not hidden;
analyze places_poi;
