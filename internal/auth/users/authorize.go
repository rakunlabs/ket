package users

import (
	"context"
	"errors"
	"fmt"

	"github.com/rakunlabs/ada/middleware/auth/identity"
)

// ErrForbidden refuses a change the acting user may not make.
var ErrForbidden = errors.New("users: not allowed")

// mayGrant reports whether actor may hand out every role in roles: each
// role's permissions must already be the actor's. Without this, anybody with
// users:write could make themselves admin.
func (s *Service) mayGrant(actor *identity.Identity, roles []string) bool {
	for _, name := range roles {
		for _, p := range s.roles[name].Permissions {
			if !s.Can(actor, p) {
				return false
			}
		}
	}

	return true
}

// mayManage reports whether actor may change the roles, password, status or
// identity of target. Accounts holding permissions the actor lacks (an
// administrator, seen from a user manager) are off limits: resetting their
// password is taking them over.
func (s *Service) mayManage(actor *identity.Identity, target *User) bool {
	return s.mayGrant(actor, target.Roles)
}

// CreateAs is Create on behalf of actor, who may only give roles whose
// permissions they hold.
func (s *Service) CreateAs(ctx context.Context, actor *identity.Identity, req CreateRequest) (*User, error) {
	roles := req.Roles
	if len(roles) == 0 {
		roles = s.policy().DefaultRoles
	}

	if !s.mayGrant(actor, roles) {
		return nil, fmt.Errorf("%w: you cannot give a role with permissions you do not have", ErrForbidden)
	}

	return s.Create(ctx, req)
}

// UpdateAs is Update on behalf of actor. Changing a user the actor does not
// outrank, or giving roles beyond the actor's own permissions, is refused.
func (s *Service) UpdateAs(ctx context.Context, actor *identity.Identity, id string, req UpdateRequest) (*User, error) {
	u, err := s.store.GetUser(ctx, id)
	if err != nil {
		return nil, err
	}

	if !s.mayManage(actor, u) {
		return nil, fmt.Errorf("%w: this account has permissions you do not have", ErrForbidden)
	}
	if req.Roles != nil && !s.mayGrant(actor, *req.Roles) {
		return nil, fmt.Errorf("%w: you cannot give a role with permissions you do not have", ErrForbidden)
	}

	return s.Update(ctx, id, req)
}

// DeleteAs is Delete on behalf of actor, with the same rule as UpdateAs.
func (s *Service) DeleteAs(ctx context.Context, actor *identity.Identity, id string) error {
	u, err := s.store.GetUser(ctx, id)
	if err != nil {
		return err
	}

	if !s.mayManage(actor, u) {
		return fmt.Errorf("%w: this account has permissions you do not have", ErrForbidden)
	}

	return s.Delete(ctx, id)
}
