import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "../../config.js";

const PROFILE_TABLE = "hospital_user_profiles";
const LOCATION_TABLE = "patient_locations";
const PATIENT_TABLE = "hospital_patients";
const AUTH_SESSION_KEY = "hospitalCurrentUser";
const STAFF_ROLES = new Set(["Reception", "Doctor", "Laboratory", "Pharmacy", "Administrator"]);
const LOCATION_UPDATE_INTERVAL_MS = 15000;
const PATIENT_FIELDS = "id, patient_number, name, age, gender, phone, status, symptoms, diagnosis, treatment, prescription, lab_request, lab_result";
const PATIENT_UPDATE_FIELDS = {
    name: "name",
    age: "age",
    gender: "gender",
    phone: "phone",
    status: "status",
    symptoms: "symptoms",
    diagnosis: "diagnosis",
    treatment: "treatment",
    prescription: "prescription",
    labRequest: "lab_request",
    labResult: "lab_result"
};

const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");
const loginMessage = document.getElementById("login-message");
const registerMessage = document.getElementById("register-message");
const authConfigMessage = document.getElementById("auth-config-message");
const authToggle = document.getElementById("auth-toggle");
const patientPortal = document.getElementById("patient-portal");
const patientLocationStatus = document.getElementById("patient-location-status");
const locationConsent = document.getElementById("location-consent");
const startLocationButton = document.getElementById("start-location-sharing");
const stopLocationButton = document.getElementById("stop-location-sharing");
const staffLocationStatus = document.getElementById("staff-location-status");
const locationTable = document.getElementById("patient-location-table");

let supabase;
let currentUser = null;
let currentProfile = null;
let locationWatchId = null;
let locationConsentAt = null;
let lastLocationUploadAt = 0;
let hasSavedLocation = false;
let locationChannel = null;
let patientChannel = null;

function setMessage(element, message, isSuccess) {
    element.textContent = message;
    element.classList.toggle("text-green-700", Boolean(isSuccess));
    element.classList.toggle("text-red-600", !isSuccess);
}

function setPatientSyncMessage(message, isError) {
    const status = document.getElementById("patient-sync-status");
    status.textContent = message;
    status.classList.toggle("hidden", !message);
    status.classList.toggle("bg-red-50", Boolean(isError));
    status.classList.toggle("text-red-700", Boolean(isError));
    status.classList.toggle("bg-green-50", Boolean(message) && !isError);
    status.classList.toggle("text-green-700", Boolean(message) && !isError);
}

function mapSharedPatient(record) {
    return {
        id: record.id,
        number: Number(record.patient_number),
        name: record.name,
        age: String(record.age),
        gender: record.gender,
        phone: record.phone || "",
        status: record.status,
        symptoms: record.symptoms || "",
        diagnosis: record.diagnosis || "",
        treatment: record.treatment || "",
        prescription: record.prescription || "",
        labRequest: record.lab_request || "",
        labResult: record.lab_result || "",
        _shared: true
    };
}

async function createSharedPatient(patient) {
    if (!supabase) throw new Error("Sign in as hospital staff before registering a patient.");
    const age = Number(patient.age);
    if (!Number.isInteger(age) || age < 0 || age > 130) {
        throw new Error("Enter a valid patient age.");
    }

    const { data, error } = await supabase
        .from(PATIENT_TABLE)
        .insert({
            name: patient.name,
            age,
            gender: patient.gender,
            phone: patient.phone,
            status: "waiting"
        })
        .select(PATIENT_FIELDS)
        .single();

    if (error) throw new Error(error.message);
    return mapSharedPatient(data);
}

async function updateSharedPatient(id, updates) {
    if (!supabase) throw new Error("Sign in as hospital staff before updating a patient.");
    const databaseUpdates = {};
    Object.entries(updates).forEach(([field, value]) => {
        const databaseField = PATIENT_UPDATE_FIELDS[field];
        if (databaseField) databaseUpdates[databaseField] = field === "age" ? Number(value) : value;
    });
    if (!Object.keys(databaseUpdates).length) {
        throw new Error("No patient fields were provided for update.");
    }

    const { data, error } = await supabase
        .from(PATIENT_TABLE)
        .update(databaseUpdates)
        .eq("id", id)
        .select(PATIENT_FIELDS)
        .single();

    if (error) throw new Error(error.message);
    return mapSharedPatient(data);
}

async function refreshSharedPatientRecords() {
    if (!supabase || !currentProfile || !STAFF_ROLES.has(currentProfile.role)) return;

    const { data, error } = await supabase
        .from(PATIENT_TABLE)
        .select(PATIENT_FIELDS)
        .order("patient_number", { ascending: true });

    if (error) {
        console.error("Could not load shared patient records:", error);
        setPatientSyncMessage(`Shared patient records could not be loaded: ${error.message}`, true);
        return;
    }

    window.receiveSharedPatientRecords(data.map(mapSharedPatient));
}

function subscribeToPatientChanges() {
    if (patientChannel) return;
    patientChannel = supabase
        .channel("hospital-shared-patient-workflow")
        .on("postgres_changes", {
            event: "*",
            schema: "public",
            table: PATIENT_TABLE
        }, refreshSharedPatientRecords)
        .subscribe(status => {
            if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
                setPatientSyncMessage("Live patient updates are unavailable. Open a department tab to refresh.", true);
            }
        });
}

function setAuthForm(registering) {
    loginForm.classList.toggle("hidden", registering);
    registerForm.classList.toggle("hidden", !registering);
    document.getElementById("auth-subtitle").textContent = registering
        ? "Create a patient account"
        : "Login to continue";
    authToggle.textContent = registering
        ? "Already have an account? Login"
        : "Do not have an account? Register";
    loginMessage.textContent = "";
    registerMessage.textContent = "";
}

function showAuthError(message) {
    setMessage(loginMessage, message, false);
    setMessage(registerMessage, message, false);
}

function validateConfiguration() {
    const validUrl = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(SUPABASE_URL);
    let validKey = SUPABASE_ANON_KEY.startsWith("sb_publishable_");
    if (!validKey && SUPABASE_ANON_KEY.startsWith("eyJ")) {
        try {
            const payloadSegment = SUPABASE_ANON_KEY.split(".")[1]
                .replace(/-/g, "+")
                .replace(/_/g, "/");
            const payload = JSON.parse(atob(payloadSegment));
            validKey = payload.role === "anon";
        } catch {
            validKey = false;
        }
    }
    if (validUrl && validKey) return true;

    authConfigMessage.textContent =
        "Supabase key hin qindaa'in. Dashboard > Project Settings > API Keys irraa Publishable/anon key fudhadhu, config.js keessatti SUPABASE_ANON_KEY irratti galchi. Secret/service_role key hin fayyadamin.";
    authConfigMessage.classList.remove("hidden");
    loginForm.querySelector('button[type="submit"]').disabled = true;
    registerForm.querySelector('button[type="submit"]').disabled = true;
    return false;
}

function updatePatientLocationControls() {
    startLocationButton.disabled = !locationConsent.checked || locationWatchId !== null;
    stopLocationButton.disabled = locationWatchId === null && !hasSavedLocation;
}

async function loadPatientLocationStatus() {
    try {
        const { data, error } = await supabase
            .from(LOCATION_TABLE)
            .select("updated_at")
            .eq("patient_id", currentUser.id)
            .maybeSingle();

        if (error) {
            setMessage(patientLocationStatus, `Could not check saved location: ${error.message}`, false);
            return;
        }

        hasSavedLocation = Boolean(data);
        if (data) {
            const updatedAt = new Date(data.updated_at).toLocaleString();
            patientLocationStatus.textContent =
                `A previous location is stored (last update: ${updatedAt}). Tracking is not active until you start it. Stop sharing to remove it.`;
        } else {
            patientLocationStatus.textContent = "Location sharing is off.";
        }
    } catch (error) {
        console.error("Could not check the saved patient location:", error);
        setMessage(patientLocationStatus, "Could not check saved location. Check your connection and try again.", false);
    } finally {
        updatePatientLocationControls();
    }
}

async function renderAuthenticatedUser(session) {
    currentUser = session.user;
    const { data: profile, error } = await supabase
        .from(PROFILE_TABLE)
        .select("user_id, full_name, role")
        .eq("user_id", currentUser.id)
        .maybeSingle();

    if (error) {
        showAuthError(`Could not load your account profile: ${error.message}`);
        return;
    }
    if (!profile) {
        showAuthError("Your account profile is missing. Run the Supabase setup SQL, then sign in again.");
        return;
    }

    currentProfile = profile;
    if (profile.role === "Patient") {
        document.getElementById("auth-screen").classList.add("hidden");
        document.getElementById("app-screen").classList.add("hidden");
        patientPortal.classList.remove("hidden");
        document.getElementById("patient-portal-name").textContent = profile.full_name;
        locationConsent.checked = false;
        await loadPatientLocationStatus();
        return;
    }

    if (!STAFF_ROLES.has(profile.role)) {
        showAuthError("This account is not approved for hospital staff access. Contact your administrator.");
        await supabase.auth.signOut();
        return;
    }

    localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify({
        id: currentUser.id,
        name: profile.full_name,
        email: currentUser.email,
        role: profile.role
    }));
    patientPortal.classList.add("hidden");
    window.openApp();
    window.render();
    await refreshSharedPatientRecords();
    subscribeToPatientChanges();
    subscribeToLocationChanges();
}

function buildLocationRow(record) {
    const row = document.createElement("tr");
    row.className = "border-t";

    const profile = Array.isArray(record.hospital_user_profiles)
        ? record.hospital_user_profiles[0]
        : record.hospital_user_profiles;
    const patientCell = document.createElement("td");
    patientCell.className = "p-3";
    patientCell.textContent = profile && profile.full_name ? profile.full_name : "Patient";

    const updatedCell = document.createElement("td");
    updatedCell.className = "p-3";
    const updatedAt = new Date(record.updated_at);
    const isStale = Date.now() - updatedAt.getTime() > 2 * 60 * 1000;
    updatedCell.textContent = `${updatedAt.toLocaleString()}${isStale ? " (last known location)" : ""}`;

    const accuracyCell = document.createElement("td");
    accuracyCell.className = "p-3";
    accuracyCell.textContent = Number.isFinite(Number(record.accuracy_m))
        ? `±${Math.round(Number(record.accuracy_m))} m`
        : "Not provided";

    const mapCell = document.createElement("td");
    mapCell.className = "p-3";
    const mapLink = document.createElement("a");
    const latitude = Number(record.latitude);
    const longitude = Number(record.longitude);
    mapLink.href = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(latitude)}&mlon=${encodeURIComponent(longitude)}#map=16/${encodeURIComponent(latitude)}/${encodeURIComponent(longitude)}`;
    mapLink.target = "_blank";
    mapLink.rel = "noopener noreferrer";
    mapLink.className = "text-blue-700 hover:underline";
    mapLink.textContent = `${latitude.toFixed(5)}, ${longitude.toFixed(5)} — Open map`;
    mapCell.appendChild(mapLink);

    row.append(patientCell, updatedCell, accuracyCell, mapCell);
    return row;
}

async function refreshStaffLocations() {
    if (!currentProfile || !STAFF_ROLES.has(currentProfile.role)) return;
    staffLocationStatus.textContent = "Loading shared patient locations...";

    try {
        const { data, error } = await supabase
            .from(LOCATION_TABLE)
            .select("patient_id, latitude, longitude, accuracy_m, updated_at, hospital_user_profiles(full_name)")
            .order("updated_at", { ascending: false });

        if (error) {
            setMessage(staffLocationStatus, `Could not load locations: ${error.message}`, false);
            return;
        }

        locationTable.replaceChildren();
        if (!data.length) {
            const emptyRow = document.createElement("tr");
            const emptyCell = document.createElement("td");
            emptyCell.colSpan = 4;
            emptyCell.className = "p-6 text-center text-slate-500";
            emptyCell.textContent = "No patients are currently sharing a location.";
            emptyRow.appendChild(emptyCell);
            locationTable.appendChild(emptyRow);
        } else {
            data.forEach(record => locationTable.appendChild(buildLocationRow(record)));
        }

        staffLocationStatus.textContent = `${data.length} patient location${data.length === 1 ? "" : "s"} available.`;
    } catch (error) {
        console.error("Could not load shared patient locations:", error);
        setMessage(staffLocationStatus, "Could not load locations. Check your connection and try again.", false);
    }
}

async function refreshRegisteredPatients() {
    if (!currentProfile || !STAFF_ROLES.has(currentProfile.role)) return;
    const status = document.getElementById("registered-patient-status");
    const table = document.getElementById("registered-patient-table");
    status.textContent = "Loading online patient registrations...";

    try {
        const { data, error } = await supabase
            .from(PROFILE_TABLE)
            .select("user_id, full_name, created_at")
            .eq("role", "Patient")
            .order("created_at", { ascending: false });

        if (error) {
            setMessage(status, `Could not load patient registrations: ${error.message}`, false);
            return;
        }

        table.replaceChildren();
        if (!data.length) {
            const emptyRow = document.createElement("tr");
            const emptyCell = document.createElement("td");
            emptyCell.colSpan = 3;
            emptyCell.className = "p-4 text-center text-slate-500";
            emptyCell.textContent = "No online patient registrations found.";
            emptyRow.appendChild(emptyCell);
            table.appendChild(emptyRow);
        } else {
            data.forEach(profile => {
                const row = document.createElement("tr");
                row.className = "border-t";

                const nameCell = document.createElement("td");
                nameCell.className = "p-3";
                nameCell.textContent = profile.full_name || "Unnamed patient";

                const dateCell = document.createElement("td");
                dateCell.className = "p-3";
                const createdAt = new Date(profile.created_at);
                dateCell.textContent = Number.isNaN(createdAt.getTime())
                    ? "Date unavailable"
                    : createdAt.toLocaleString();

                const referenceCell = document.createElement("td");
                referenceCell.className = "p-3 font-mono text-sm";
                referenceCell.textContent = profile.user_id.slice(0, 8);

                row.append(nameCell, dateCell, referenceCell);
                table.appendChild(row);
            });
        }

        status.textContent = `${data.length} online patient account${data.length === 1 ? "" : "s"} found.`;
    } catch (error) {
        console.error("Could not load online patient registrations:", error);
        setMessage(status, "Could not load patient registrations. Check your connection and staff permissions.", false);
    }
}

function subscribeToLocationChanges() {
    if (locationChannel) return;
    locationChannel = supabase
        .channel("hospital-patient-location-changes")
        .on("postgres_changes", {
            event: "*",
            schema: "public",
            table: LOCATION_TABLE
        }, () => {
            refreshStaffLocations();
        })
        .subscribe(status => {
            if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
                setMessage(staffLocationStatus, "Live refresh is unavailable. Use Refresh to check again.", false);
            }
        });
}

async function uploadLocation(position) {
    if (!currentUser || locationWatchId === null) return;
    const now = Date.now();
    if (now - lastLocationUploadAt < LOCATION_UPDATE_INTERVAL_MS) return;

    lastLocationUploadAt = now;
    const { latitude, longitude, accuracy } = position.coords;
    let error;
    try {
        ({ error } = await supabase
            .from(LOCATION_TABLE)
            .upsert({
                patient_id: currentUser.id,
                latitude,
                longitude,
                accuracy_m: accuracy,
                consented_at: locationConsentAt,
                updated_at: new Date(now).toISOString()
            }, { onConflict: "patient_id" }));
    } catch (requestError) {
        console.error("Could not save patient location:", requestError);
        error = { message: "Check your network connection and try again." };
    }

    if (error) {
        if (locationWatchId !== null) navigator.geolocation.clearWatch(locationWatchId);
        locationWatchId = null;
        setMessage(patientLocationStatus, `Location could not be saved: ${error.message}`, false);
        updatePatientLocationControls();
        return;
    }

    hasSavedLocation = true;
    patientLocationStatus.textContent = `Sharing is on. Last update: ${new Date(now).toLocaleString()}.`;
    updatePatientLocationControls();
}

function startLocationSharing() {
    if (!locationConsent.checked) {
        setMessage(patientLocationStatus, "Please confirm consent before sharing your location.", false);
        return;
    }
    if (!navigator.geolocation) {
        setMessage(patientLocationStatus, "This browser does not support device location.", false);
        return;
    }
    if (!window.isSecureContext && location.hostname !== "localhost") {
        setMessage(patientLocationStatus, "Location sharing requires HTTPS. Open the website through a secure address.", false);
        return;
    }

    locationConsentAt = new Date().toISOString();
    lastLocationUploadAt = 0;
    locationWatchId = navigator.geolocation.watchPosition(
        position => uploadLocation(position),
        error => {
            if (locationWatchId !== null) navigator.geolocation.clearWatch(locationWatchId);
            locationWatchId = null;
            const message = error.code === error.PERMISSION_DENIED
                ? "Location permission was denied. Allow location access in your browser and try again."
                : error.code === error.TIMEOUT
                    ? "The location request timed out. Check GPS and try again."
                    : "Could not read the device location. Check GPS and try again.";
            setMessage(patientLocationStatus, message, false);
            updatePatientLocationControls();
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
    );
    patientLocationStatus.textContent = "Waiting for your device location permission...";
    updatePatientLocationControls();
}

async function stopLocationSharing() {
    if (locationWatchId !== null) {
        navigator.geolocation.clearWatch(locationWatchId);
        locationWatchId = null;
    }

    let error;
    try {
        ({ error } = await supabase
            .from(LOCATION_TABLE)
            .delete()
            .eq("patient_id", currentUser.id));
    } catch (requestError) {
        console.error("Could not remove the saved patient location:", requestError);
        error = { message: "Check your network connection and try again." };
    }

    if (error) {
        setMessage(patientLocationStatus, `Sharing stopped on this device, but saved location could not be removed: ${error.message}`, false);
        updatePatientLocationControls();
        return false;
    }

    hasSavedLocation = false;
    locationConsent.checked = false;
    patientLocationStatus.textContent = "Location sharing is off and the saved location was removed.";
    updatePatientLocationControls();
    return true;
}

async function signOut() {
    let locationCleanupFailed = false;
    if (currentProfile && currentProfile.role === "Patient") {
        locationCleanupFailed = !(await stopLocationSharing());
    }

    let error;
    try {
        ({ error } = await supabase.auth.signOut());
    } catch (requestError) {
        console.error("Could not sign out:", requestError);
        showAuthError("Could not sign out because the server could not be reached. Try again.");
        return;
    }
    if (error) {
        showAuthError(`Could not sign out: ${error.message}`);
        return;
    }

    currentUser = null;
    currentProfile = null;
    localStorage.removeItem(AUTH_SESSION_KEY);
    if (locationChannel) {
        await supabase.removeChannel(locationChannel);
        locationChannel = null;
    }
    if (patientChannel) {
        await supabase.removeChannel(patientChannel);
        patientChannel = null;
    }
    window.openAuth();
    if (locationCleanupFailed) {
        setMessage(loginMessage, "You are signed out, but the previous location could not be removed. Contact hospital staff.", false);
    }
}

authToggle.addEventListener("click", () => {
    setAuthForm(registerForm.classList.contains("hidden"));
});

loginForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!supabase) {
        showAuthError("Supabase settings are incomplete. Update config.js before logging in.");
        return;
    }
    const submitButton = loginForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    setMessage(loginMessage, "", false);
    const email = document.getElementById("login-email").value.trim().toLowerCase();
    const password = document.getElementById("login-password").value;

    try {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) {
            setMessage(loginMessage, error.message, false);
            return;
        }
        await renderAuthenticatedUser(data.session);
    } catch (error) {
        console.error("Login failed:", error);
        setMessage(loginMessage, "Login failed. Check your connection and try again.", false);
    } finally {
        submitButton.disabled = false;
    }
});

registerForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!supabase) {
        showAuthError("Supabase settings are incomplete. Update config.js before registering.");
        return;
    }
    const submitButton = registerForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    setMessage(registerMessage, "", false);
    const fullName = document.getElementById("register-name").value.trim();
    const email = document.getElementById("register-email").value.trim().toLowerCase();
    const password = document.getElementById("register-password").value;

    try {
        const { data, error } = await supabase.auth.signUp({
            email,
            password,
            options: { data: { full_name: fullName } }
        });
        if (error) {
            setMessage(registerMessage, error.message, false);
            return;
        }

        registerForm.reset();
        if (data.session) {
            await renderAuthenticatedUser(data.session);
        } else {
            setAuthForm(false);
            setMessage(loginMessage, "Registration received. Check your email to confirm the account, then log in.", true);
        }
    } catch (error) {
        console.error("Registration failed:", error);
        setMessage(registerMessage, "Registration failed. Check your connection and try again.", false);
    } finally {
        submitButton.disabled = false;
    }
});

document.getElementById("logout-btn").addEventListener("click", signOut);
document.getElementById("patient-logout-btn").addEventListener("click", signOut);
locationConsent.addEventListener("change", updatePatientLocationControls);
startLocationButton.addEventListener("click", startLocationSharing);
stopLocationButton.addEventListener("click", stopLocationSharing);
document.getElementById("refresh-locations").addEventListener("click", refreshStaffLocations);
document.querySelector('[data-tab="locations"]').addEventListener("click", refreshStaffLocations);
document.getElementById("refresh-registered-patients").addEventListener("click", refreshRegisteredPatients);
document.querySelector('[data-tab="patients"]').addEventListener("click", refreshRegisteredPatients);
["reception", "doctor", "lab", "pharmacy"].forEach(tabName => {
    document.querySelector(`[data-tab="${tabName}"]`).addEventListener("click", refreshSharedPatientRecords);
});

window.hospitalPatientApi = {
    create: createSharedPatient,
    update: updateSharedPatient
};

if (validateConfiguration()) {
    supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
            autoRefreshToken: true,
            persistSession: true,
            detectSessionInUrl: true
        }
    });

    try {
        const { data, error } = await supabase.auth.getSession();
        if (error) {
            showAuthError(`Could not check your login session: ${error.message}`);
            window.openAuth();
        } else if (data.session) {
            await renderAuthenticatedUser(data.session);
        } else {
            window.openAuth();
        }
    } catch (error) {
        console.error("Could not check the login session:", error);
        showAuthError("Could not connect to Supabase. Check the project settings and try again.");
        window.openAuth();
    }
}
