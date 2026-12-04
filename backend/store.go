package main

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
)

// Store is the durable state used by the hosted service. Values are plain
// structs with JSON tags; every read in a transaction must happen before its
// first write, which matches Firestore's transaction rules.
type Store interface {
	Tx(ctx context.Context, work func(Tx) error) error
	Query(ctx context.Context, q Query, each func(id string, data []byte) error) error
}

type Tx interface {
	Get(collection, id string, target any) (bool, error)
	Count(ctx context.Context, q Query) (int, error)
	Set(collection, id string, value any) error
	Delete(collection, id string) error
}

type Query struct {
	Collection string
	Equal      map[string]any
	AtLeast    map[string]int64
	OrderBy    string
	Descending bool
	Limit      int
}

var errReadAfterWrite = errors.New("store: read after write in transaction")

// memoryStore serves local mode and tests. Transactions are serialized.
type memoryStore struct {
	mu   sync.Mutex
	data map[string]map[string][]byte
	// persist, when set, makes a transaction's writes durable before they are
	// applied; an error aborts the transaction. It runs under mu.
	persist func(writes map[string]map[string][]byte) error
}

func newMemoryStore() *memoryStore {
	return &memoryStore{data: map[string]map[string][]byte{}}
}

type memoryTx struct {
	store  *memoryStore
	writes map[string]map[string][]byte
	wrote  bool
}

func (s *memoryStore) Tx(ctx context.Context, work func(Tx) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx := &memoryTx{store: s, writes: map[string]map[string][]byte{}}
	if err := work(tx); err != nil {
		return err
	}
	if s.persist != nil && len(tx.writes) > 0 {
		if err := s.persist(tx.writes); err != nil {
			return err
		}
	}
	s.apply(tx.writes)
	return nil
}

func (s *memoryStore) apply(writes map[string]map[string][]byte) {
	for collection, docs := range writes {
		if s.data[collection] == nil {
			s.data[collection] = map[string][]byte{}
		}
		for id, doc := range docs {
			if doc == nil {
				delete(s.data[collection], id)
			} else {
				s.data[collection][id] = doc
			}
		}
	}
}

func (t *memoryTx) Get(collection, id string, target any) (bool, error) {
	if t.wrote {
		return false, errReadAfterWrite
	}
	doc, ok := t.store.data[collection][id]
	if !ok {
		return false, nil
	}
	return true, json.Unmarshal(doc, target)
}

func (t *memoryTx) Count(ctx context.Context, q Query) (int, error) {
	if t.wrote {
		return 0, errReadAfterWrite
	}
	count := 0
	for _, doc := range t.store.data[q.Collection] {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		var fields map[string]any
		if json.Unmarshal(doc, &fields) == nil && q.matches(fields) {
			count++
			if q.Limit > 0 && count >= q.Limit {
				break
			}
		}
	}
	return count, nil
}

func (q Query) matches(fields map[string]any) bool {
	for key, want := range q.Equal {
		got, _ := json.Marshal(fields[key])
		expected, _ := json.Marshal(want)
		if string(got) != string(expected) {
			return false
		}
	}
	for key, minimum := range q.AtLeast {
		if value, ok := fields[key].(float64); !ok || value < float64(minimum) {
			return false
		}
	}
	return true
}

func (t *memoryTx) Set(collection, id string, value any) error {
	doc, err := json.Marshal(value)
	if err != nil {
		return err
	}
	t.put(collection, id, doc)
	return nil
}

func (t *memoryTx) Delete(collection, id string) error {
	t.put(collection, id, nil)
	return nil
}

func (t *memoryTx) put(collection, id string, doc []byte) {
	t.wrote = true
	if t.writes[collection] == nil {
		t.writes[collection] = map[string][]byte{}
	}
	t.writes[collection][id] = doc
}

func (s *memoryStore) Query(ctx context.Context, q Query, each func(string, []byte) error) error {
	s.mu.Lock()
	type row struct {
		id     string
		doc    []byte
		fields map[string]any
	}
	var rows []row
	for id, doc := range s.data[q.Collection] {
		var fields map[string]any
		if json.Unmarshal(doc, &fields) == nil && q.matches(fields) {
			rows = append(rows, row{id, doc, fields})
		}
	}
	s.mu.Unlock()
	if q.OrderBy != "" {
		slices.SortStableFunc(rows, func(a, b row) int {
			x, _ := a.fields[q.OrderBy].(float64)
			y, _ := b.fields[q.OrderBy].(float64)
			result := 0
			if x < y {
				result = -1
			} else if x > y {
				result = 1
			}
			if q.Descending {
				result = -result
			}
			return result
		})
	} else {
		slices.SortFunc(rows, func(a, b row) int { return strings.Compare(string(a.doc), string(b.doc)) })
	}
	for i, r := range rows {
		if q.Limit > 0 && i >= q.Limit {
			break
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := each(r.id, r.doc); err != nil {
			return err
		}
	}
	return nil
}
