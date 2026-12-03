package main

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"cloud.google.com/go/firestore"
	pb "cloud.google.com/go/firestore/apiv1/firestorepb"
	"google.golang.org/api/iterator"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// ttlField is stored as a Firestore timestamp so a TTL policy can expire it.
const ttlField = "expireAt"

type firestoreStore struct{ client *firestore.Client }

func newFirestoreStore(ctx context.Context, project, database string) (*firestoreStore, error) {
	client, err := firestore.NewClientWithDatabase(ctx, project, database)
	if err != nil {
		return nil, err
	}
	return &firestoreStore{client: client}, nil
}

type firestoreTx struct {
	client *firestore.Client
	tx     *firestore.Transaction
}

func (s *firestoreStore) Tx(ctx context.Context, work func(Tx) error) error {
	return s.client.RunTransaction(ctx, func(ctx context.Context, tx *firestore.Transaction) error {
		return work(&firestoreTx{client: s.client, tx: tx})
	}, firestore.MaxAttempts(8))
}

func (t *firestoreTx) Get(collection, id string, target any) (bool, error) {
	snapshot, err := t.tx.Get(t.client.Collection(collection).Doc(id))
	if status.Code(err) == codes.NotFound {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, fromFirestore(snapshot.Data(), target)
}

func (t *firestoreTx) Count(ctx context.Context, q Query) (int, error) {
	query := firestoreQuery(t.client, q)
	result, err := query.NewAggregationQuery().WithCount("count").Transaction(t.tx).Get(ctx)
	if err != nil {
		return 0, err
	}
	count, ok := result["count"].(*pb.Value)
	if !ok {
		return 0, errors.New("store: missing count")
	}
	return int(count.GetIntegerValue()), nil
}

func (t *firestoreTx) Set(collection, id string, value any) error {
	fields, err := toFirestore(value)
	if err != nil {
		return err
	}
	return t.tx.Set(t.client.Collection(collection).Doc(id), fields)
}

func (t *firestoreTx) Delete(collection, id string) error {
	return t.tx.Delete(t.client.Collection(collection).Doc(id))
}

func firestoreQuery(client *firestore.Client, q Query) firestore.Query {
	query := client.Collection(q.Collection).Query
	for key, value := range q.Equal {
		query = query.Where(key, "==", value)
	}
	for key, minimum := range q.AtLeast {
		query = query.Where(key, ">=", minimum)
	}
	if q.OrderBy != "" {
		direction := firestore.Asc
		if q.Descending {
			direction = firestore.Desc
		}
		query = query.OrderBy(q.OrderBy, direction)
	}
	if q.Limit > 0 {
		query = query.Limit(q.Limit)
	}
	return query
}

func (s *firestoreStore) Query(ctx context.Context, q Query, each func(string, []byte) error) error {
	query := firestoreQuery(s.client, q)
	docs := query.Documents(ctx)
	defer docs.Stop()
	for {
		snapshot, err := docs.Next()
		if err == iterator.Done {
			return nil
		}
		if err != nil {
			return err
		}
		data, err := json.Marshal(normalizeFirestore(snapshot.Data()))
		if err != nil {
			return err
		}
		if err := each(snapshot.Ref.ID, data); err != nil {
			return err
		}
	}
}

func toFirestore(value any) (map[string]any, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var fields map[string]any
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	for key, raw := range fields {
		if number, ok := raw.(float64); ok {
			if key == ttlField {
				fields[key] = time.Unix(int64(number), 0).UTC()
			} else if number == float64(int64(number)) {
				fields[key] = int64(number)
			}
		}
	}
	return fields, nil
}

func normalizeFirestore(fields map[string]any) map[string]any {
	for key, raw := range fields {
		if stamp, ok := raw.(time.Time); ok {
			fields[key] = stamp.Unix()
		}
	}
	return fields
}

func fromFirestore(fields map[string]any, target any) error {
	data, err := json.Marshal(normalizeFirestore(fields))
	if err != nil {
		return err
	}
	return json.Unmarshal(data, target)
}
