package io.transmeet.controller;

import io.transmeet.service.AuthService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class UserPageController {
    private final AuthService auth;

    public UserPageController(AuthService auth) {
        this.auth = auth;
    }

    @GetMapping({"/", "/login", "/register", "/verify-email", "/reset-password"})
    public String workspace(HttpServletRequest request, Model model) {
        var session = auth.resolveSession(request);
        model.addAttribute("authenticated", session != null);
        model.addAttribute("email", session == null ? "" : session.user().email);
        model.addAttribute("emailVerified", session != null && session.user().emailVerified);
        model.addAttribute("requestPath", request.getRequestURI());
        return "workspace";
    }
}
