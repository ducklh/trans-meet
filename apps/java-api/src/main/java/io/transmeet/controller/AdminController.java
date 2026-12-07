package io.transmeet.controller;

import io.transmeet.service.AdminService;
import io.transmeet.service.AdminService.ActionResult;
import io.transmeet.service.AdminService.AdminIdentity;
import io.transmeet.service.AdminService.AdminUser;
import io.transmeet.service.AdminService.AuditEntry;
import io.transmeet.service.AdminService.CreateIpPolicy;
import io.transmeet.service.AdminService.CreateSensitiveTerm;
import io.transmeet.service.AdminService.Dashboard;
import io.transmeet.service.AdminService.IpPolicy;
import io.transmeet.service.AdminService.SensitiveTerm;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/admin")
public class AdminController {
    private final AdminService service;

    public AdminController(AdminService service) {
        this.service = service;
    }

    @GetMapping("/me")
    AdminIdentity me(HttpServletRequest request) {
        return service.currentAdmin(request);
    }

    @GetMapping("/dashboard")
    Dashboard dashboard(HttpServletRequest request) {
        return service.dashboard(request);
    }

    @GetMapping("/users")
    List<AdminUser> users(HttpServletRequest request, @RequestParam(required = false) String q) {
        return service.searchUsers(request, q);
    }

    @PostMapping("/users/{id}/lock")
    ActionResult lockUser(HttpServletRequest request, @PathVariable String id) {
        return service.setUserLocked(request, id, true);
    }

    @PostMapping("/users/{id}/unlock")
    ActionResult unlockUser(HttpServletRequest request, @PathVariable String id) {
        return service.setUserLocked(request, id, false);
    }

    @PostMapping("/users/{id}/revoke-sessions")
    ActionResult revokeSessions(HttpServletRequest request, @PathVariable String id) {
        return service.revokeUserSessions(request, id);
    }

    @GetMapping("/ip-policies")
    List<IpPolicy> ipPolicies(HttpServletRequest request) {
        return service.listIpPolicies(request);
    }

    @PostMapping("/ip-policies")
    IpPolicy createIpPolicy(HttpServletRequest request, @RequestBody(required = false) CreateIpPolicy body) {
        return service.createIpPolicy(request, body);
    }

    @DeleteMapping("/ip-policies/{id}")
    ActionResult deleteIpPolicy(HttpServletRequest request, @PathVariable String id) {
        return service.deleteIpPolicy(request, id);
    }

    @GetMapping("/sensitive-terms")
    List<SensitiveTerm> sensitiveTerms(HttpServletRequest request) {
        return service.listSensitiveTerms(request);
    }

    @PostMapping("/sensitive-terms")
    SensitiveTerm createSensitiveTerm(
            HttpServletRequest request, @RequestBody(required = false) CreateSensitiveTerm body) {
        return service.createSensitiveTerm(request, body);
    }

    @DeleteMapping("/sensitive-terms/{id}")
    ActionResult deleteSensitiveTerm(HttpServletRequest request, @PathVariable String id) {
        return service.deleteSensitiveTerm(request, id);
    }

    @GetMapping("/audit")
    List<AuditEntry> audit(HttpServletRequest request, @RequestParam(defaultValue = "100") int limit) {
        return service.listAuditEvents(request, limit);
    }
}
