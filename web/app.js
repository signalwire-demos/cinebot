// SignalWire WebRTC Configuration
// Token and destination will be fetched dynamically from /get_token
let currentToken = null;
let currentDestination = null;

// Global state
let client = null;
let call = null;
let callSubscriptions = []; // every RxJS subscription for the session, torn down on disconnect
let remoteVideo = null;
let lastTrackSignature = '';
let isContentDisplayed = false;

// UI Elements - will be initialized after DOM loads
let elements = {};

// Placeholder images as data URLs (URL encoded to handle Unicode)
const PLACEHOLDER_POSTER = 'data:image/svg+xml,' + encodeURIComponent(`
<svg width="200" height="300" xmlns="http://www.w3.org/2000/svg">
  <rect width="200" height="300" fill="#1a1a1a"/>
  <rect x="60" y="110" width="80" height="80" fill="#333" rx="5"/>
  <circle cx="100" cy="150" r="25" fill="none" stroke="#555" stroke-width="3"/>
  <rect x="50" y="140" width="100" height="20" fill="#333"/>
  <rect x="70" y="125" width="10" height="10" fill="#555"/>
  <rect x="120" y="125" width="10" height="10" fill="#555"/>
</svg>`);

const PLACEHOLDER_PROFILE = 'data:image/svg+xml,' + encodeURIComponent(`
<svg width="200" height="200" xmlns="http://www.w3.org/2000/svg">
  <rect width="200" height="200" fill="#1a1a1a"/>
  <circle cx="100" cy="80" r="35" fill="#333"/>
  <path d="M 50 150 Q 100 120 150 150 L 150 180 L 50 180 Z" fill="#333"/>
</svg>`);

// Initialize the app when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    console.log('CineBot app initializing...');
    initializeElements();
    attachEventListeners();
    setupThemePicker();
    showBuildVersion();
    console.log('CineBot app initialized');
});


// Theme picker -- sets data-theme on <html> and persists it. The saved theme is
// already applied pre-paint by the inline script in index.html's <head>; this
// only syncs the control and handles changes.
function setupThemePicker() {
    const select = document.getElementById('themeSelect');
    if (!select) return;
    // Validate against the real options: an unknown stored value leaves
    // select.value empty and renders the dropdown blank.
    const known = Array.from(select.options).map((o) => o.value);
    let saved = 'hollywood';
    try { saved = localStorage.getItem('cinebotTheme') || 'hollywood'; } catch (e) {}
    if (!known.includes(saved)) {
        console.warn(`Unknown saved theme '${saved}' - falling back to hollywood`);
        saved = 'hollywood';
    }
    document.documentElement.setAttribute('data-theme', saved);
    select.value = saved;
    try { localStorage.setItem('cinebotTheme', saved); } catch (e) {}

    select.addEventListener('change', (e) => {
        const t = e.target.value || 'hollywood';
        document.documentElement.setAttribute('data-theme', t);
        try { localStorage.setItem('cinebotTheme', t); } catch (e) {}
    });
}

// Name the commit this instance is running, in the page footer.
//
// Fetched rather than baked in, so it follows a deploy without the page being
// rebuilt: /api/version resolves the commit from whatever the deploy path
// makes available (see resolve_commit in app.py).
//
// The footer stays hidden unless a real commit comes back. A visitor seeing
// "Build unknown" is worse than no footer, and the endpoint deliberately
// returns unknown rather than guessing.
async function showBuildVersion() {
    // Toggles only the build half: the footer also carries the theme picker,
    // which must stay visible whether or not the commit is known.
    const info = document.getElementById('buildInfo');
    const link = document.getElementById('buildCommit');
    if (!info || !link) return;
    try {
        const resp = await fetch('/api/version', { cache: 'no-store' });
        if (!resp.ok) return;
        const v = await resp.json();
        if (!v || !v.short) return;
        link.textContent = v.short;
        link.title = `${v.commit} (via ${v.source})`;
        if (v.repo && v.commit) link.href = `${v.repo}/commit/${v.commit}`;
        info.classList.remove('hidden');
    } catch (e) {
        // A demo must not fail to load because it could not name its build.
        console.warn('Build version unavailable:', e);
    }
}

function initializeElements() {
    elements = {
        // App container
        appContainer: document.getElementById('appContainer'),
        // Connection elements
        connectBtn: document.getElementById('connectBtn'),
        hangupBtn: document.getElementById('hangupBtn'),
        statusText: document.getElementById('statusText'),
        statusIndicator: document.querySelector('.status-pulse'),
        welcomeScreen: document.getElementById('welcomeScreen'),
        
        // Agent elements
        agentContainer: document.getElementById('agentContainer'),
        videoContainer: document.getElementById('videoContainer'),
        
        // Movie display elements
        movieDisplay: document.getElementById('movieDisplay'),
        movieBackdrop: document.getElementById('movieBackdrop'),
        moviePoster: document.getElementById('moviePoster'),
        movieTitle: document.getElementById('movieTitle'),
        movieTagline: document.getElementById('movieTagline'),
        movieYear: document.getElementById('movieYear'),
        movieRuntime: document.getElementById('movieRuntime'),
        movieRating: document.getElementById('movieRating'),
        movieGenres: document.getElementById('movieGenres'),
        movieOverview: document.getElementById('movieOverview'),
        watchProviders: document.getElementById('watchProviders'),
        providersGrid: document.getElementById('providersGrid'),
        castSection: document.getElementById('castSection'),
        castCarousel: document.getElementById('castCarousel'),
        similarSection: document.getElementById('similarSection'),
        similarCarousel: document.getElementById('similarCarousel'),
        
        // Search and trending
        searchResults: document.getElementById('searchResults'),
        searchTitle: document.getElementById('searchTitle'),
        moviesGrid: document.getElementById('moviesGrid'),
        trendingSection: document.getElementById('trendingSection'),
        trendingCarousel: document.getElementById('trendingCarousel'),
        
        // Person display
        personDisplay: document.getElementById('personDisplay'),
        personPhoto: document.getElementById('personPhoto'),
        personName: document.getElementById('personName'),
        personDepartment: document.getElementById('personDepartment'),
        personBirthday: document.getElementById('personBirthday'),
        personBio: document.getElementById('personBio'),
        filmographyCarousel: document.getElementById('filmographyCarousel'),
        
        // Modal and loading
        trailerModal: document.getElementById('trailerModal'),
        trailerFrame: document.getElementById('trailerFrame'),
        loadingState: document.getElementById('loadingState'),
        
        // Buttons
        watchTrailerBtn: document.getElementById('watchTrailerBtn'),
        closeTrailerBtn: document.getElementById('closeTrailerBtn')
    };
}

function attachEventListeners() {
    // Connection buttons
    elements.connectBtn.addEventListener('click', connect);
    elements.hangupBtn.addEventListener('click', disconnect);
    
    // Quick action buttons
    // Trending button removed - use voice commands instead
    
    // Modal close button
    elements.closeTrailerBtn?.addEventListener('click', () => closeTrailer());

    // Clicking the backdrop (outside the video) closes it too, and Escape --
    // both must go through closeTrailer() so the hold is released. Leaving a
    // caller held because they dismissed the trailer a different way would
    // mute the agent until the server-side timeout expired.
    elements.trailerModal?.addEventListener('click', (ev) => {
        if (ev.target === elements.trailerModal) closeTrailer();
    });
    document.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape' && elements.trailerModal &&
            !elements.trailerModal.classList.contains('hidden')) {
            closeTrailer();
        }
    });
}

// Helper to reset connect button to original state
function resetConnectButton() {
    elements.connectBtn.disabled = false;
    elements.connectBtn.innerHTML = `
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path d="M8 5v14l11-7z" fill="currentColor"/>
        </svg>
        <span>Connect to CineBot</span>
    `;
}

// Fetch a guest token (+ destination address) from the backend.
// Throws with a useful message on any error shape, including the legacy
// tuple bug (an array body returned with HTTP 200).
async function fetchGuestToken() {
    const resp = await fetch('/get_token');
    let data = await resp.json();
    if (Array.isArray(data)) {
        data = data[0] || {};
    }
    if (!resp.ok || data.error) {
        throw new Error(data.error || `Token request failed (HTTP ${resp.status})`);
    }
    if (!data.token || !data.address) {
        throw new Error('Token response missing token/address');
    }
    return data;
}

// Connection Functions
async function connect() {
    try {
        elements.connectBtn.disabled = true;
        const textSpan = elements.connectBtn.querySelector('span');
        if (textSpan) textSpan.textContent = 'Connecting...';
        updateStatus('Getting token...', 'connecting');

        // The v4 CDN bundle exposes the SignalWire class on the SignalWire namespace
        if (!window.SignalWire || typeof window.SignalWire.SignalWire !== 'function') {
            console.error('SignalWire SDK structure:', window.SignalWire);
            throw new Error('SignalWire.SignalWire constructor not found');
        }

        // Fetch the first token up front so a backend problem fails fast
        // (and gives us the destination address to dial)
        const tokenData = await fetchGuestToken();
        currentToken = tokenData.token;
        currentDestination = tokenData.address;
        console.log('Token received, destination:', currentDestination);

        updateStatus('Connecting...', 'connecting');

        // v4 client takes a credential provider; the SDK calls authenticate()
        // whenever it needs a (fresh) token. Guest tokens from /get_token work
        // as bearer credentials. Construction begins connecting immediately.
        console.log('Initializing SignalWire client...');
        let usedInitialToken = false;
        client = new window.SignalWire.SignalWire({
            authenticate: async () => {
                if (!usedInitialToken) {
                    usedInitialToken = true;
                    return { token: currentToken };
                }
                // SDK wants a fresh token (expiry/reconnect) - mint another
                const data = await fetchGuestToken();
                currentToken = data.token;
                return { token: data.token };
            }
        });

        // Surface SDK errors/warnings (replaces the old logLevel: 'debug')
        callSubscriptions.push(client.errors$.subscribe((err) => {
            console.error('SignalWire client error:', err);
        }));
        callSubscriptions.push(client.warnings$.subscribe((warn) => {
            console.warn('SignalWire client warning:', warn?.code, warn?.message);
        }));

        // Wait until the client session is up before dialing.
        // isConnected$ replays its current value synchronously on subscribe,
        // so resolve via a flag and defer the unsubscribe. Time out rather
        // than hang if the connection never comes up (bad creds never error).
        await new Promise((resolve, reject) => {
            let settled = false;
            const timer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    reject(new Error('Timed out connecting to SignalWire'));
                }
            }, 15000);
            const sub = client.isConnected$.subscribe({
                next: (connected) => {
                    if (connected && !settled) {
                        settled = true;
                        clearTimeout(timer);
                        setTimeout(() => sub.unsubscribe(), 0);
                        resolve();
                    }
                },
                error: (err) => {
                    if (!settled) {
                        settled = true;
                        clearTimeout(timer);
                        reject(err);
                    }
                }
            });
        });

        console.log('Client connected, dialing', currentDestination);

        // Dial the agent address. Video is receive-only: the avatar comes
        // from the platform, the user only sends audio (v4 replacement for
        // negotiateVideo, and no camera permission prompt). dial() connects -
        // there is no start() step.
        call = await client.dial(currentDestination, {
            audio: true,
            video: false,
            receiveAudio: true,
            receiveVideo: true,
            userVariables: {
                userName: 'CineBot User',
                interface: 'web-ui',
                timestamp: new Date().toISOString(),
                extension: 'cinebot'
            }
        });

        console.log('Call created:', call);

        // Render the remote (avatar) stream in our own video element
        setupRemoteMedia(call);

        // User events from the AI drive the movie UI. Payload arrives in
        // evt.params; handleUserEvent unwraps both emit shapes.
        callSubscriptions.push(call.subscribe('user_event').subscribe((evt) => {
            console.log('User event:', evt);
            handleUserEvent(evt?.params ?? evt);
        }));

        // Call lifecycle - one status$ stream replaces the old event zoo.
        // Deduplicate teardown: status can emit multiple terminal values and
        // the SDK completes subjects on destroy (sometimes without a
        // terminal status first).
        let sawConnected = false;
        let disconnectTriggered = false;

        const handleDisconnectEvent = (reason) => {
            console.log(`Call ended (${reason})`);
            if (disconnectTriggered) {
                return;
            }
            disconnectTriggered = true;
            // Use setTimeout to ensure we don't interrupt the event flow
            setTimeout(() => disconnect(), 100);
        };

        callSubscriptions.push(call.status$.subscribe({
            next: (status) => {
                console.log('Call status:', status);
                if (status === 'connected' && !sawConnected) {
                    sawConnected = true;
                    handleConnected();
                } else if (status === 'disconnected' || status === 'failed' || status === 'destroyed') {
                    handleDisconnectEvent(status);
                }
            },
            complete: () => handleDisconnectEvent('complete'),
            error: (err) => {
                console.error('Call status error:', err);
                handleDisconnectEvent('error');
            }
        }));

    } catch (error) {
        console.error('Failed to connect:', error);
        console.error('Error details:', error.message, error.stack);

        // Handle specific permission errors
        let errorMessage = 'Connection Failed';
        if (error.name === 'NotAllowedError' || (error.message && error.message.includes('Permission denied'))) {
            errorMessage = 'Microphone access denied. Please allow permissions and try again.';
        } else if (error.name === 'NotFoundError' || (error.message && error.message.includes('not found'))) {
            errorMessage = 'No microphone found. Please check your devices.';
        } else if (error.message) {
            errorMessage = `Connection Failed: ${error.message}`;
        }

        disconnect();
        updateStatus(errorMessage, 'error');
    }
}

// Attach the remote stream (avatar video + audio) to a <video> element we
// own inside #videoContainer. v4 has no rootElement - media is rendered by
// the app. The SDK re-emits the same MediaStream object as tracks arrive,
// so re-attach whenever the track set changes, not just on a new stream.
// The element stays unmuted: it carries the remote audio, and connect is
// user-gesture-initiated so autoplay with sound is allowed.
function setupRemoteMedia(activeCall) {
    const videoContainer = document.getElementById('videoContainer');

    remoteVideo = document.createElement('video');
    remoteVideo.id = 'remoteVideo';
    remoteVideo.autoplay = true;
    remoteVideo.playsInline = true;
    remoteVideo.setAttribute('playsinline', '');
    videoContainer.appendChild(remoteVideo);

    lastTrackSignature = '';
    callSubscriptions.push(activeCall.remoteStream$.subscribe((stream) => {
        if (!stream || !remoteVideo) {
            return;
        }
        const signature = stream.getTracks().map((t) => `${t.kind}:${t.id}`).sort().join('|');
        if (remoteVideo.srcObject === stream && signature === lastTrackSignature) {
            return;
        }
        lastTrackSignature = signature;
        console.log('Attaching remote stream, tracks:', signature);
        remoteVideo.srcObject = stream;
        remoteVideo.play().catch((e) => console.warn('Video play() blocked:', e));
    }));
}

function disconnect() {
    console.log('Disconnecting...');

    // Drop any trailer hold before the call goes away; call.id is read inside,
    // and it is gone once the call is torn down.
    releaseTrailerHold();

    // Drop all RxJS subscriptions from this session
    callSubscriptions.forEach((sub) => {
        try {
            sub.unsubscribe();
        } catch (e) {
            // already closed
        }
    });
    callSubscriptions = [];

    call = null;

    // Disconnect the client (closes the socket and releases media)
    if (client) {
        try {
            client.disconnect();
        } catch (e) {
            console.log('Client disconnect error:', e);
        }
        client = null;
    }

    // Stop remote media and remove our video element
    if (remoteVideo) {
        if (remoteVideo.srcObject) {
            remoteVideo.srcObject.getTracks().forEach((track) => track.stop());
            remoteVideo.srcObject = null;
        }
        remoteVideo.remove();
        remoteVideo = null;
    }
    lastTrackSignature = '';

    handleDisconnect();
}

function handleConnected() {
    console.log('Connected successfully');
    updateStatus('Connected', 'connected');
    
    // Hide welcome screen
    if (elements.welcomeScreen) {
        elements.welcomeScreen.style.display = 'none';
    }
    
    // Ensure agent container and video are visible
    if (elements.agentContainer) {
        elements.agentContainer.style.display = 'block';
        elements.agentContainer.style.visibility = 'visible';
    }
    if (elements.videoContainer) {
        elements.videoContainer.style.display = 'block';
        elements.videoContainer.style.visibility = 'visible';
    }
    
    // Update buttons
    elements.connectBtn.style.display = 'none';
    elements.hangupBtn.style.display = 'flex';
    
    // Quick actions removed
    
    // Show voice indicator
    // Voice indicator removed
}

function handleDisconnect() {
    console.log('Disconnected');

    // Hide status indicator when disconnected
    document.getElementById('connectionStatus').style.display = 'none';

    // Clear any displayed content
    clearAllDisplays();

    // Force move agent back to center on disconnect
    moveAgentToCenter(true);

    // Show welcome screen
    if (elements.welcomeScreen) {
        elements.welcomeScreen.style.display = 'flex';
    }

    // Update buttons and restore connect button
    elements.connectBtn.style.display = 'flex';
    resetConnectButton();
    elements.hangupBtn.style.display = 'none';

    // Reset state
    isContentDisplayed = false;
}

// Event Handler
function handleUserEvent(params) {
    console.log('Handling user event:', params);
    
    // Extract event data - handle different event structures
    let eventData = params;
    if (params && params.params) {
        eventData = params.params;
    }
    if (params && params.event) {
        eventData = params.event;
    }
    
    if (!eventData || !eventData.type) {
        console.log('No valid event data found');
        return;
    }
    
    switch (eventData.type) {
        case 'movie_search_results':
            console.log('Received movie_search_results event:', eventData.data);
            displaySearchResults(eventData.data);
            break;
        case 'movie_details':
            displayMovieDetails(eventData.data);
            break;
        case 'cast_crew_display':
            displayCastCrew(eventData.data);
            break;
        case 'trailer_available':
            // Automatically play the trailer when AI sends it
            if (eventData.data.video) {
                playTrailer(eventData.data.video);
            }
            break;
        case 'person_details':
            displayPersonDetails(eventData.data);
            break;
        case 'person_search_results':
            displayPersonSearchResults(eventData.data);
            break;
        case 'trending_movies':
            displayTrending(eventData.data);
            break;
        case 'similar_movies':
            displaySimilarMovies(eventData.data);
            break;
        case 'similar_movie':
            displaySimilarMovies(eventData.data);
            break;
        case 'genre_movies':
            displayGenreMovies(eventData.data);
            break;
        case 'watch_providers':
            displayWatchProviders(eventData.data);
            break;
        case 'clear_display':
            clearAllDisplays();
            break;
        case 'tv_details':
            displayTVDetails(eventData.data);
            break;
        case 'tv_search_results':
            displayTVSearchResults(eventData.data);
            break;
        case 'season_details':
            displaySeasonDetails(eventData.data);
            break;
        case 'trending_tv':
            displayTrendingTV(eventData.data);
            break;
        case 'multi_search_results':
            displayMultiSearchResults(eventData.data);
            break;
        case 'now_playing':
            displayNowPlaying(eventData.data);
            break;
        case 'video_available':
            if (eventData.data.video) {
                playTrailer(eventData.data.video);
            }
            break;
        case 'videos_available':
            if (eventData.data.playing) {
                playTrailer(eventData.data.playing);
            }
            break;
        case 'watchlist_updated':
            console.log('Watchlist updated:', eventData.data.watchlist);
            // Could display a notification or update UI
            break;
        case 'discover_movie_results':
            displayDiscoverResults(eventData.data, 'movie');
            break;
        case 'discover_tv_results':
            displayDiscoverResults(eventData.data, 'tv');
            break;
        case 'similar_tv':
            displaySimilarTV(eventData.data);
            break;
        case 'person_search_results':
            displayPersonSearchResults(eventData.data);
            break;
        case 'genre_movies':
            displayGenreMovies(eventData.data);
            break;
    }
}

// Display Functions
function displaySearchResults(data) {
    clearAllDisplays();
    hideAllSections();
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = 'Search Results';
    elements.moviesGrid.innerHTML = '';
    
    data.results.forEach((movie, index) => {
        const card = createMovieCard(movie, index + 1);
        elements.moviesGrid.appendChild(card);
    });
    
    moveAgentToCorner();
    // Audio handled by backend
}

function displayMovieDetails(details) {
    clearAllDisplays();
    hideAllSections();
    
    // Clear the default background when showing movie content
    if (elements.appContainer) {
        elements.appContainer.style.backgroundImage = 'none';
    }
    
    // Move agent to corner when displaying content
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
    
    // Set the entire page background to the movie's backdrop
    if (details.backdrop_path) {
        document.body.style.backgroundImage = `linear-gradient(to bottom, rgba(0,0,0,0.4), rgba(0,0,0,0.8)), url(${details.backdrop_path})`;
        document.body.style.backgroundSize = 'cover';
        document.body.style.backgroundPosition = 'center';
        document.body.style.backgroundAttachment = 'fixed';
    }
    
    // Set backdrop and poster
    if (details.backdrop_path) {
        elements.movieBackdrop.src = details.backdrop_path;
        elements.movieBackdrop.style.display = 'block';
    } else {
        elements.movieBackdrop.style.display = 'none';
    }
    
    if (details.poster_path) {
        elements.moviePoster.src = details.poster_path;
    } else {
        elements.moviePoster.src = ''; // Let CSS placeholder show
    }
    
    // Set movie info - use logo image if available, otherwise text
    if (details.logo_path) {
        elements.movieTitle.innerHTML = `<img src="${details.logo_path}" alt="${details.title}" class="movie-logo">`;
    } else {
        elements.movieTitle.textContent = details.title;
    }
    elements.movieTagline.textContent = details.tagline || '';
    
    // Add content rating badge before year/runtime
    const metaContainer = document.querySelector('.movie-meta');
    metaContainer.innerHTML = ''; // Clear existing content
    
    // Add content rating badge if available
    if (details.content_rating) {
        const ratingBadge = document.createElement('span');
        ratingBadge.className = `content-rating rating-${details.content_rating.toLowerCase().replace('-', '')}`;
        ratingBadge.textContent = details.content_rating;
        metaContainer.appendChild(ratingBadge);
    }
    
    // Add year
    if (details.release_date) {
        const yearSpan = document.createElement('span');
        yearSpan.className = 'movie-year';
        yearSpan.textContent = details.release_date.split('-')[0];
        metaContainer.appendChild(yearSpan);
    }
    
    // Add runtime
    if (details.runtime) {
        const runtimeSpan = document.createElement('span');
        runtimeSpan.className = 'movie-runtime';
        runtimeSpan.textContent = `${details.runtime} min`;
        metaContainer.appendChild(runtimeSpan);
    }
    
    // Create star rating display
    const rating = details.vote_average || 0;
    const stars = Math.round(rating / 2); // Convert 10-point scale to 5 stars
    const starDisplay = '★'.repeat(stars) + '☆'.repeat(5 - stars);
    
    const ratingSpan = document.createElement('span');
    ratingSpan.className = 'movie-rating';
    ratingSpan.innerHTML = `
        <svg class="star-icon" viewBox="0 0 24 24">
            <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>
        </svg>
        ${starDisplay} <span class="rating-number">${rating.toFixed(1)}/10</span>
    `;
    metaContainer.appendChild(ratingSpan);
    
    elements.movieOverview.textContent = details.overview || '';
    
    // Set genres
    elements.movieGenres.innerHTML = '';
    if (details.genres) {
        details.genres.forEach(genre => {
            const tag = document.createElement('span');
            tag.className = 'genre-tag';
            tag.textContent = genre;
            elements.movieGenres.appendChild(tag);
        });
    }
    
    // Display streaming providers if available
    if (details.watch_providers && details.watch_providers.providers) {
        displayWatchProviders(details.watch_providers);
    }
    
    // Show cast if available
    if (details.cast && details.cast.length > 0) {
        displayCastCrew({ cast: details.cast, crew: details.crew || [] });
    }
    
    // Don't show similar movies since we can't interact with them
    
    elements.movieDisplay.classList.remove('hidden');
    moveAgentToCorner();
    // Audio handled by backend
}

function displayCastCrew(data) {
    // Note: This only updates the cast section, not the full display
    // If this is being called without movie_details, we should not clear the display
    elements.castCarousel.innerHTML = '';
    
    if (data.cast && data.cast.length > 0) {
        data.cast.forEach(member => {
            const card = document.createElement('div');
            card.className = 'cast-member';
            card.innerHTML = `
                <img src="${member.profile_path || PLACEHOLDER_PROFILE}" alt="${member.name}" class="cast-photo" onerror="this.src='${PLACEHOLDER_PROFILE}'">
                <div class="cast-name">${member.name}</div>
                <div class="cast-character">${member.character || ''}</div>
            `;
            // No click handler - browser can't send events to AI
            elements.castCarousel.appendChild(card);
        });
        
        elements.castSection.classList.remove('hidden');
    }
}

function displaySimilarMovies(data) {
    // Clear everything and hide default background
    clearAllDisplays();
    hideAllSections();
    
    // Clear the default background
    if (elements.appContainer) {
        elements.appContainer.style.backgroundImage = 'none';
    }
    
    // Move agent to corner
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
    
    // Show similar movies in the search results section
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = 'Similar Movies';
    elements.moviesGrid.innerHTML = '';
    
    // Handle both data.movies and data.items formats
    const movies = data.movies || data.items || [];
    
    if (movies.length > 0) {
        movies.forEach((movie, index) => {
            const card = createMovieCard(movie, index + 1);
            elements.moviesGrid.appendChild(card);
        });
    }
}

function displayNowPlaying(data) {
    // Clear everything first
    clearAllDisplays();
    
    // Clear the default background when showing now playing content
    if (elements.appContainer) {
        elements.appContainer.style.backgroundImage = 'none';
    }
    
    // Then display now playing movies
    hideAllSections();
    elements.searchResults.classList.remove('hidden');
    // get_new_releases reuses this view and names its own list.
    elements.searchTitle.textContent = data.title || 'Now Playing in Theaters';
    elements.moviesGrid.innerHTML = '';
    elements.moviesGrid.className = 'movies-grid'; // Reset class name
    
    // Display dates if available
    if (data.dates) {
        const dateInfo = document.createElement('div');
        dateInfo.className = 'date-info';
        dateInfo.textContent = `Showing movies from ${new Date(data.dates.minimum).toLocaleDateString()} to ${new Date(data.dates.maximum).toLocaleDateString()}`;
        elements.searchResults.insertBefore(dateInfo, elements.moviesGrid);
    }
    
    // Display all now playing movies in a grid with position numbers
    if (data && data.results) {
        data.results.forEach((movie, index) => {
            const card = createMovieCard(movie, index + 1);
            
            // Add "In Theaters" badge
            const badge = document.createElement('div');
            badge.className = 'in-theaters-badge';
            badge.textContent = data.badge || 'In Theaters';
            card.appendChild(badge);
            
            elements.moviesGrid.appendChild(card);
        });
    }
    
    // Move agent to corner when displaying content
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
}

function displayTrending(data) {
    // Clear everything first
    clearAllDisplays();
    
    // Clear the default background when showing trending content
    if (elements.appContainer) {
        elements.appContainer.style.backgroundImage = 'none';
    }
    
    // Then display trending
    hideAllSections();
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = 'Trending Movies This Week';
    elements.moviesGrid.innerHTML = '';
    elements.moviesGrid.className = 'movies-grid'; // Reset class name
    
    // Display all trending movies in a grid with position numbers
    if (data && data.results) {
        data.results.forEach((movie, index) => {
            const card = createMovieCard(movie, index + 1);
            elements.moviesGrid.appendChild(card);
        });
    }
    
    // Move agent to corner when displaying content
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
}

// TV Show Display Functions
function displayTVDetails(details) {
    clearAllDisplays();
    hideAllSections();
    
    // Clear the default background when showing TV content
    if (elements.appContainer) {
        elements.appContainer.style.backgroundImage = 'none';
    }
    
    // Move agent to corner when displaying content
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
    
    // Set the entire page background to the TV show's backdrop
    if (details.backdrop_path) {
        document.body.style.backgroundImage = `linear-gradient(to bottom, rgba(0,0,0,0.4), rgba(0,0,0,0.8)), url(${details.backdrop_path})`;
        document.body.style.backgroundSize = 'cover';
        document.body.style.backgroundPosition = 'center';
        document.body.style.backgroundAttachment = 'fixed';
    }
    
    // Set backdrop and poster
    if (details.backdrop_path) {
        elements.movieBackdrop.src = details.backdrop_path;
        elements.movieBackdrop.style.display = 'block';
    } else {
        elements.movieBackdrop.style.display = 'none';
    }
    
    if (details.poster_path) {
        elements.moviePoster.src = details.poster_path;
    }
    
    // Set TV show info (reusing movie elements since layout is similar)
    // Use logo image if available, otherwise text
    if (details.logo_path) {
        elements.movieTitle.innerHTML = `<img src="${details.logo_path}" alt="${details.name}" class="movie-logo">`;
    } else {
        elements.movieTitle.textContent = details.name || '';
    }
    elements.movieTagline.textContent = details.tagline || '';
    
    // Format TV-specific metadata. Rebuild the meta row from scratch:
    // displayMovieDetails clears it with innerHTML, which detaches the
    // static #movieYear/#movieRuntime/#movieRating spans.
    const firstAirYear = details.first_air_date ? new Date(details.first_air_date).getFullYear() : '';
    const lastAirYear = details.last_air_date ? new Date(details.last_air_date).getFullYear() : '';
    const yearRange = lastAirYear && lastAirYear !== firstAirYear ? `${firstAirYear}-${lastAirYear}` : firstAirYear;

    // Show comprehensive TV show runtime and season info
    let runtimeText = [];

    // Add episode runtime if available
    if (details.episode_run_time && Array.isArray(details.episode_run_time) && details.episode_run_time.length > 0) {
        const avgRuntime = Math.round(details.episode_run_time.reduce((a, b) => a + b, 0) / details.episode_run_time.length);
        runtimeText.push(`${avgRuntime} min/episode`);
    }

    // Add season count
    if (details.number_of_seasons) {
        runtimeText.push(`${details.number_of_seasons} season${details.number_of_seasons !== 1 ? 's' : ''}`);
    }

    // Add episode count
    if (details.number_of_episodes) {
        runtimeText.push(`${details.number_of_episodes} episodes`);
    }

    const tvMetaContainer = document.querySelector('.movie-meta');
    tvMetaContainer.innerHTML = '';

    if (yearRange) {
        const yearSpan = document.createElement('span');
        yearSpan.className = 'movie-year';
        yearSpan.textContent = yearRange;
        tvMetaContainer.appendChild(yearSpan);
    }

    const runtimeSpan = document.createElement('span');
    runtimeSpan.className = 'movie-runtime';
    runtimeSpan.textContent = runtimeText.length > 0 ? runtimeText.join(' • ') : (details.status || '');
    tvMetaContainer.appendChild(runtimeSpan);

    if (details.vote_average) {
        const ratingSpan = document.createElement('span');
        ratingSpan.className = 'movie-rating';
        ratingSpan.innerHTML = `
            <svg class="star-icon" viewBox="0 0 24 24">
                <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>
            </svg>
            <span class="rating-number">${details.vote_average.toFixed(1)}/10</span>
        `;
        tvMetaContainer.appendChild(ratingSpan);
    }
    
    // Set genres
    elements.movieGenres.innerHTML = '';
    if (details.genres) {
        details.genres.forEach(genre => {
            const genreTag = document.createElement('span');
            genreTag.className = 'genre-tag';
            genreTag.textContent = genre;
            elements.movieGenres.appendChild(genreTag);
        });
    }
    
    elements.movieOverview.textContent = details.overview || '';
    
    // Display cast if available
    if (details.cast && details.cast.length > 0) {
        elements.castCarousel.innerHTML = '';
        details.cast.slice(0, 10).forEach(member => {
            const card = document.createElement('div');
            card.className = 'cast-member';
            card.innerHTML = `
                <img src="${member.profile_path || PLACEHOLDER_PROFILE}" alt="${member.name}" class="cast-photo" onerror="this.src='${PLACEHOLDER_PROFILE}'">
                <div class="cast-name">${member.name}</div>
                <div class="cast-character">${member.character || ''}</div>
            `;
            elements.castCarousel.appendChild(card);
        });
        elements.castSection.classList.remove('hidden');
    }
    
    // Display seasons if available (TV shows have seasons data)
    if (details.seasons && details.seasons.length > 0) {
        console.log(`Displaying ${details.seasons.length} seasons for TV show`);
        
        // Create or find seasons section
        let seasonsSection = document.getElementById('seasonsSection');
        if (!seasonsSection) {
            seasonsSection = document.createElement('div');
            seasonsSection.id = 'seasonsSection';
            seasonsSection.className = 'seasons-section';
            seasonsSection.innerHTML = '<h2>Seasons</h2><div class="seasons-carousel" id="seasonsCarousel"></div>';
            // Insert after cast section or at end of movie content
            const movieContent = document.querySelector('.movie-content');
            if (movieContent) {
                movieContent.appendChild(seasonsSection);
            }
        }
        
        const seasonsCarousel = document.getElementById('seasonsCarousel');
        seasonsCarousel.innerHTML = '';
        
        // Sort seasons by season number and display all
        const sortedSeasons = [...details.seasons].sort((a, b) => a.season_number - b.season_number);
        
        sortedSeasons.forEach((season, index) => {
            // Only skip season 0 if it has no episodes
            if (season.season_number === 0 && season.episode_count === 0) return;
            
            const seasonCard = document.createElement('div');
            seasonCard.className = 'season-card';
            
            // Handle special season 0
            const seasonLabel = season.season_number === 0 ? 'Specials' : `Season ${season.season_number}`;
            
            seasonCard.innerHTML = `
                <div class="season-number">${seasonLabel}</div>
                <div class="season-name">${season.name || seasonLabel}</div>
                <div class="season-episodes">${season.episode_count || 0} episodes</div>
                ${season.air_date ? `<div class="season-year">${new Date(season.air_date).getFullYear()}</div>` : ''}
            `;
            seasonsCarousel.appendChild(seasonCard);
        });
        
        seasonsSection.classList.remove('hidden');
        seasonsSection.style.display = 'block'; // Force display
    } else {
        console.log('No seasons data available for TV show');
    }
    
    // Don't display similar shows by default for TV - only show if explicitly requested
    // Hide the similar section for TV shows
    if (elements.similarSection) {
        elements.similarSection.classList.add('hidden');
    }
    
    // Display watch providers if available
    if (details.watch_providers && details.watch_providers.providers) {
        displayWatchProviders(details.watch_providers);
    }
    
    // Store current trailer if available
    if (details.videos && details.videos.length > 0) {
        currentTrailer = details.videos[0];
    }
    
    elements.movieDisplay.classList.remove('hidden');
    moveAgentToCorner();
}

function displayTVSearchResults(data) {
    clearAllDisplays();
    hideAllSections();
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = 'TV Show Search Results';
    elements.moviesGrid.innerHTML = '';
    
    data.results.forEach((show, index) => {
        const card = createTVCard(show, index + 1);
        elements.moviesGrid.appendChild(card);
    });
    
    moveAgentToCorner();
}

function displayTrendingTV(data) {
    clearAllDisplays();
    
    // Clear the default background when showing trending TV content
    if (elements.appContainer) {
        elements.appContainer.style.backgroundImage = 'none';
    }
    
    hideAllSections();
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = 'Trending TV Shows This Week';
    elements.moviesGrid.innerHTML = '';
    elements.moviesGrid.className = 'movies-grid'; // Reset class name
    
    // Display all trending TV shows in a grid with position numbers
    if (data && data.results) {
        data.results.forEach((show, index) => {
            const card = createTVCard(show, index + 1);
            elements.moviesGrid.appendChild(card);
        });
    }
    
    // Move agent to corner when displaying content
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
}

function displaySeasonDetails(data) {
    clearAllDisplays();
    hideAllSections();
    
    // Clear the default background when showing season content
    if (elements.appContainer) {
        elements.appContainer.style.backgroundImage = 'none';
    }
    
    // Move agent to corner when displaying content
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
    
    // Display season details as a list of episodes
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = `${data.name || 'Season Details'}`;
    elements.moviesGrid.innerHTML = '';
    elements.moviesGrid.className = 'episode-list'; // Use different styling for episodes
    
    if (data.episodes && Array.isArray(data.episodes)) {
        data.episodes.forEach((episode, index) => {
            const episodeCard = document.createElement('div');
            episodeCard.className = 'episode-card';

            // Add episode number badge
            const badge = document.createElement('div');
            badge.className = 'episode-badge';
            badge.textContent = `E${episode.episode_number || index + 1}`;
            episodeCard.appendChild(badge);
            
            // Episode thumbnail
            if (episode.still_path) {
                const thumbnail = document.createElement('img');
                thumbnail.src = episode.still_path;
                thumbnail.alt = episode.name || `Episode ${episode.episode_number}`;
                thumbnail.className = 'episode-thumbnail';
                thumbnail.onerror = function() { this.src = PLACEHOLDER_POSTER; };
                episodeCard.appendChild(thumbnail);
            }
            
            // Episode info
            const info = document.createElement('div');
            info.className = 'episode-info';
            
            const title = document.createElement('h3');
            title.className = 'episode-title';
            title.textContent = `${episode.episode_number}. ${episode.name || `Episode ${episode.episode_number}`}`;
            info.appendChild(title);
            
            if (episode.air_date) {
                const airDate = document.createElement('div');
                airDate.className = 'episode-air-date';
                airDate.textContent = `Aired: ${new Date(episode.air_date).toLocaleDateString()}`;
                info.appendChild(airDate);
            }
            
            if (episode.runtime) {
                const runtime = document.createElement('div');
                runtime.className = 'episode-runtime';
                runtime.textContent = `${episode.runtime} minutes`;
                info.appendChild(runtime);
            }
            
            if (episode.overview) {
                const overview = document.createElement('p');
                overview.className = 'episode-overview';
                overview.textContent = episode.overview;
                info.appendChild(overview);
            }
            
            if (episode.vote_average) {
                const rating = document.createElement('div');
                rating.className = 'episode-rating';
                rating.innerHTML = `⭐ ${episode.vote_average.toFixed(1)}/10`;
                info.appendChild(rating);
            }
            
            episodeCard.appendChild(info);
            elements.moviesGrid.appendChild(episodeCard);
        });
    } else {
        // Fallback if no episodes data
        const noData = document.createElement('div');
        noData.className = 'no-data-message';
        noData.textContent = 'No episode information available';
        elements.moviesGrid.appendChild(noData);
    }
    
    moveAgentToCorner();
}

function createTVCard(show, position = null) {
    const card = document.createElement('div');
    card.className = 'movie-card';

    const firstAirYear = show.first_air_date ? ` (${new Date(show.first_air_date).getFullYear()})` : '';

    // Add position number badge if provided
    const positionBadge = position ? `<div class="position-badge">${position}</div>` : '';
    
    card.innerHTML = `
        ${positionBadge}
        <img src="${show.poster_path || PLACEHOLDER_POSTER}" alt="${show.name}" class="movie-card-poster" onerror="this.src='${PLACEHOLDER_POSTER}'">
        <div class="movie-card-title">
            ${show.name}
            <div class="movie-card-year">${firstAirYear}</div>
        </div>
    `;
    
    // Store ID as data attribute for debugging
    card.dataset.tvId = show.id;
    
    return card;
}

function createPersonCard(person, position = null) {
    const card = document.createElement('div');
    card.className = 'movie-card';

    const knownFor = person.known_for_department || 'Unknown';
    const knownForMovies = person.known_for && person.known_for.length > 0
        ? person.known_for.map(item => item.title || item.name).slice(0, 2).join(', ')
        : '';

    // Add position number badge if provided
    const positionBadge = position ? `<div class="position-badge">${position}</div>` : '';

    card.innerHTML = `
        ${positionBadge}
        <img src="${person.profile_path ? `https://image.tmdb.org/t/p/w500${person.profile_path}` : PLACEHOLDER_PROFILE}" alt="${person.name}" class="movie-card-poster" onerror="this.src='${PLACEHOLDER_PROFILE}'">
        <div class="movie-card-title">
            ${person.name}
            <div class="movie-card-year">${knownFor}</div>
            ${knownForMovies ? `<div class="person-known-for">${knownForMovies}</div>` : ''}
        </div>
    `;
    
    // Store ID as data attribute for debugging
    card.dataset.personId = person.id;
    
    return card;
}

function displayMultiSearchResults(data) {
    clearAllDisplays();
    hideAllSections();
    
    // Clear the default background
    if (elements.appContainer) {
        elements.appContainer.style.backgroundImage = 'none';
    }
    
    // Move agent to corner
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
    
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = 'Search Results (Movies & TV Shows)';
    elements.moviesGrid.innerHTML = '';
    
    if (data.results) {
        data.results.forEach((item, index) => {
            let card;
            const position = index + 1; // Add position for numbering
            if (item.media_type === 'tv') {
                card = createTVCard(item, position);
            } else if (item.media_type === 'movie') {
                card = createMovieCard(item, position);
            } else if (item.media_type === 'person') {
                // Could create a person card in future
                return;
            }
            if (card) {
                // Add a media type badge
                const badge = document.createElement('div');
                badge.className = 'media-type-badge';
                badge.textContent = item.media_type === 'tv' ? 'TV' : 'Movie';
                card.appendChild(badge);
                elements.moviesGrid.appendChild(card);
            }
        });
    }
}

function displayPersonDetails(person) {
    clearAllDisplays();
    hideAllSections();
    
    // Move agent to corner when displaying content
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
    
    // Use the search results section to display person with all their movies
    elements.searchResults.classList.remove('hidden');
    
    // Create a header section for person info
    const headerHTML = `
        <div class="person-header">
            <img class="person-header-photo" src="${person.profile_path || PLACEHOLDER_PROFILE}"
                 alt="${person.name}" onerror="this.src='${PLACEHOLDER_PROFILE}'">
            <div class="person-header-info">
                <div class="person-header-name">${person.name}</div>
                <div class="person-header-dept">${person.known_for_department || ''}</div>
                ${person.birthday ? `<div class="person-header-dates">Born ${person.birthday}${person.deathday ? ` &middot; Died ${person.deathday}` : ''}</div>` : ''}
                ${person.total_movie_count ? `<div class="person-header-count">${person.total_movie_count} movies</div>` : ''}
                <div class="person-header-bio">${person.biography || 'No biography available.'}</div>
            </div>
        </div>
    `;
    
    elements.searchTitle.innerHTML = headerHTML;
    
    // Display all movies in a grid
    elements.moviesGrid.innerHTML = '';
    if (person.filmography && person.filmography.length > 0) {
        person.filmography.forEach(movie => {
            const card = createMovieCard(movie);
            elements.moviesGrid.appendChild(card);
        });
    }
    
    moveAgentToCorner();
}

function displayPersonSearchResults(data) {
    clearAllDisplays();
    hideAllSections();
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = 'People Search Results';
    elements.moviesGrid.innerHTML = '';
    
    data.results.forEach(person => {
        const card = document.createElement('div');
        card.className = 'person-card movie-card';
        card.innerHTML = `
            <img src="${person.profile_path || '/assets/no-profile.jpg'}" alt="${person.name}" class="movie-card-poster">
            <div class="movie-card-title">${person.name}</div>
        `;
        // No click handler - browser can't send events to AI
        elements.moviesGrid.appendChild(card);
    });
    
    moveAgentToCorner();
}

function displayGenreMovies(data) {
    clearAllDisplays();
    hideAllSections();
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = `${data.genre} Movies`;
    elements.moviesGrid.innerHTML = '';
    elements.moviesGrid.className = 'movies-grid'; // Reset class
    
    data.movies.forEach(movie => {
        const card = createMovieCard(movie);
        elements.moviesGrid.appendChild(card);
    });
    
    moveAgentToCorner();
}

function displayWatchProviders(data) {
    if (!data.providers || data.providers.length === 0) return;
    
    elements.providersGrid.innerHTML = '';
    
    // Add small heading if we have a link
    if (data.link) {
        const heading = document.createElement('span');
        heading.className = 'providers-heading';
        heading.textContent = 'Watch: ';
        elements.providersGrid.appendChild(heading);
    }
    
    data.providers.forEach(provider => {
        const providerLink = document.createElement('a');
        providerLink.className = 'provider-logo';
        providerLink.href = data.link || '#';
        providerLink.target = '_blank'; // Opens in new tab
        providerLink.rel = 'noopener noreferrer'; // Security best practice
        providerLink.title = `Watch on ${provider.provider_name}`;
        providerLink.innerHTML = `
            <img src="${provider.logo_path}" alt="${provider.provider_name}">
            <span class="provider-type">${provider.type === 'flatrate' ? 'Stream' : provider.type === 'rent' ? 'Rent' : provider.type === 'buy' ? 'Buy' : 'Free'}</span>
        `;
        elements.providersGrid.appendChild(providerLink);
    });
    
    elements.watchProviders.classList.remove('hidden');
}

// Helper Functions
function createMovieCard(movie, position = null) {
    const card = document.createElement('div');
    card.className = 'movie-card';

    // Add position number badge if provided
    if (position) {
        const badge = document.createElement('div');
        badge.className = 'position-badge';
        badge.textContent = position;
        card.appendChild(badge);
    }
    
    const poster = document.createElement('img');
    poster.src = movie.poster_path || PLACEHOLDER_POSTER;
    poster.alt = movie.title;
    poster.className = 'movie-card-poster';
    poster.onerror = function() { this.src = PLACEHOLDER_POSTER; };
    
    const title = document.createElement('div');
    title.className = 'movie-card-title';
    title.textContent = movie.title;
    
    // Add year if available for better identification
    if (movie.release_date) {
        const year = document.createElement('div');
        year.className = 'movie-card-year';
        year.textContent = movie.release_date.substring(0, 4);
        title.appendChild(year);
    }
    
    card.appendChild(poster);
    card.appendChild(title);
    
    // Store ID as data attribute for debugging
    card.dataset.movieId = movie.id;
    
    // No click handler - browser can't send events to AI
    
    return card;
}

function moveAgentToCorner() {
    if (elements.agentContainer) {
        elements.agentContainer.classList.remove('centered');
        elements.agentContainer.classList.add('corner');
        // Ensure the container is visible
        elements.agentContainer.style.display = 'block';
        elements.agentContainer.style.visibility = 'visible';
        isContentDisplayed = true; // Once moved to corner, stay there
    }
}

function moveAgentToCenter(forceMove = false) {
    // Only move to center if we haven't displayed content yet
    // or if explicitly forced (during disconnect)
    if (elements.agentContainer && (!isContentDisplayed || forceMove)) {
        elements.agentContainer.classList.remove('corner');
        elements.agentContainer.classList.add('centered');
        // Ensure the container is visible
        elements.agentContainer.style.display = 'block';
        elements.agentContainer.style.visibility = 'visible';
        if (forceMove) {
            isContentDisplayed = false; // Reset the flag if forced
        }
    }
}

function hideAllSections() {
    // Hide content sections but NEVER hide the agent container
    elements.movieDisplay.classList.add('hidden');
    elements.searchResults.classList.add('hidden');
    elements.trendingSection.classList.add('hidden');
    elements.personDisplay.classList.add('hidden');
    elements.trailerModal.classList.add('hidden');
    elements.castSection.classList.add('hidden');
    elements.similarSection.classList.add('hidden');
    elements.watchProviders.classList.add('hidden');
    
    // Also reset the background when hiding sections
    document.body.style.backgroundImage = '';
    document.body.style.backgroundSize = '';
    document.body.style.backgroundPosition = '';
    document.body.style.backgroundAttachment = '';
    
    // Ensure agent container stays visible
    if (elements.agentContainer) {
        elements.agentContainer.style.display = 'block';
        elements.agentContainer.style.visibility = 'visible';
    }
}

function clearAllDisplays() {
    hideAllSections();
    // Don't move agent back to center - it should stay in corner once content has been shown
    // Only move back to center on disconnect
    
    // Close trailer modal if open. Goes through closeTrailer() so the mic is
    // restored too -- hiding the modal directly here used to leave the caller
    // muted for the rest of the call.
    if (elements.trailerModal && !elements.trailerModal.classList.contains('hidden')) {
        closeTrailer();
    }
    
    // Clear any dynamically created seasons section
    const seasonsSection = document.getElementById('seasonsSection');
    if (seasonsSection) {
        seasonsSection.remove();
    }
    
    // Reset the backdrop background
    document.body.style.backgroundImage = '';
    document.body.style.backgroundSize = '';
    document.body.style.backgroundPosition = '';
    document.body.style.backgroundAttachment = '';
}

// Trailer Functions
let currentTrailer = null;

// ---------------------------------------------------------------------------
// Trailer hold
//
// Why the agent used to talk through the whole trailer: it is not the trailer
// audio being transcribed. The caller simply goes SILENT while watching, and
// the platform's attention_timeout (the SDK's own template ships 15000ms)
// fires to re-engage them -- so the agent pipes up every ~15s, over the film.
//
// Putting the AI on hold for the duration is the actual fix: hold pauses
// speech detection and the agent does not respond, so no attention timeout
// fires and nothing is transcribed either.
//
// The browser drives it because only the browser knows two things the server
// cannot: the real runtime of the video (the YouTube player reports it) and
// the moment the viewer closed it early. The server-side timeout is only a
// backstop for a browser that disappears mid-video.
//
// An earlier attempt muted the microphone instead. That treated the symptom
// and made it worse -- total silence is exactly what trips the attention
// timeout.
// ---------------------------------------------------------------------------
// Provisional hold placed the instant a trailer opens, before the player has
// reported anything. Long enough to cover a typical trailer if the refine step
// never happens; closing the trailer releases it regardless.
const TRAILER_HOLD_FALLBACK_S = 300;

let trailerHeld = false;
let trailerRefined = false;
let ytPlayer = null;
let ytApiLoading = null;

function currentCallId() {
    // Verified to be the same id the platform uses for this call, which is
    // what /trailer/hold authorizes against.
    return (call && call.id) ? call.id : null;
}

function loadYouTubeApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (ytApiLoading) return ytApiLoading;
    ytApiLoading = new Promise((resolve) => {
        const previous = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => {
            if (typeof previous === 'function') previous();
            resolve();
        };
        const s = document.createElement('script');
        s.src = 'https://www.youtube.com/iframe_api';
        s.onerror = () => resolve();   // fall back to no hold rather than hang
        document.head.appendChild(s);
    });
    return ytApiLoading;
}

async function holdForTrailer(seconds, refine) {
    const callId = currentCallId();
    // `refine` re-issues the hold once the player reports the true runtime.
    // Without it the first (provisional) hold would win and the agent would
    // come back mid-film, or sit silent long after a short trailer ended.
    if (!callId || (trailerHeld && !refine)) return;
    // onReady and onStateChange(PLAYING) both refine, and both fire for the
    // first trailer of a session. Comparing the value is not enough --
    // getDuration drifts by a second between the two events -- so refine at
    // most once per trailer.
    if (refine) {
        if (trailerRefined) return;
        trailerRefined = true;
    }
    try {
        const resp = await fetch('/trailer/hold', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ call_id: callId, seconds })
        });
        trailerHeld = resp.ok;
        if (!resp.ok) console.warn('Trailer hold rejected:', resp.status);
    } catch (e) {
        console.warn('Trailer hold request failed:', e);
    }
}

async function releaseTrailerHold() {
    if (!trailerHeld) return;
    trailerHeld = false;               // cleared first: a failed release must
                                       // not leave us thinking we are held
    trailerRefined = false;
    const callId = currentCallId();
    if (!callId) return;
    try {
        await fetch('/trailer/unhold', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ call_id: callId })
        });
    } catch (e) {
        console.warn('Trailer unhold request failed:', e);
    }
}

// Attach the YouTube player once and reuse it. destroy() removes the iframe
// element, which would break the next playTrailer(), so the player is kept
// alive for the life of the page and the video is swapped with loadVideoById.
function attachYouTubePlayer() {
    if (ytPlayer || !window.YT || !window.YT.Player) return;
    const refineFromPlayer = (target) => {
        const d = Math.ceil((target && target.getDuration && target.getDuration()) || 0);
        if (d > 0) holdForTrailer(d + 5, true);
    };
    ytPlayer = new window.YT.Player('trailerFrame', {
        events: {
            // Both are wired on purpose. onReady gives the duration as early
            // as possible; onStateChange PLAYING fires for every video, so it
            // also covers the second and later trailers of a session, where
            // onReady has already been and gone.
            onReady: (e) => refineFromPlayer(e.target),
            onStateChange: (e) => {
                const YTS = window.YT.PlayerState;
                if (e.data === YTS.PLAYING) {
                    refineFromPlayer(e.target);
                } else if (e.data === YTS.ENDED) {
                    closeTrailer();
                }
            }
        }
    });
}

function playTrailer(video) {
    const trailerVideo = video || currentTrailer;
    if (trailerVideo) {
        // YouTube embed parameters:
        // autoplay=1 - Start playing automatically
        // mute=1 - Start muted (required for autoplay in most browsers)
        // controls=1 - Show video controls
        // rel=0 - Don't show related videos at the end
        // modestbranding=1 - Reduce YouTube branding
        // fs=1 - Allow fullscreen
        const params = new URLSearchParams({
            autoplay: 1,
            mute: 0, // Not muted so user can hear (may prevent autoplay in some browsers)
            controls: 1,
            rel: 0,
            modestbranding: 1,
            fs: 1,
            iv_load_policy: 3, // Hide annotations
            color: 'red', // Red progress bar
            showinfo: 0, // Hide video title/uploader before playing
            // Required for the IFrame API. Without these the YT.Player below
            // is constructed but never completes its handshake, so onReady and
            // onStateChange never fire -- which silently disables the hold's
            // refine-to-real-duration step and auto-close when a trailer ends.
            enablejsapi: 1,
            origin: window.location.origin
        });
        
        // Reuse the player across trailers; only set src for the first one,
        // or the YT.Player attached to this iframe is torn out from under us.
        if (ytPlayer && typeof ytPlayer.loadVideoById === 'function') {
            ytPlayer.loadVideoById(trailerVideo.key);
        } else {
            elements.trailerFrame.src =
                `https://www.youtube.com/embed/${trailerVideo.key}?${params.toString()}`;
        }
        elements.trailerModal.classList.remove('hidden');
        currentTrailer = trailerVideo;

        trailerRefined = false;   // each trailer gets one refine

        // Hold IMMEDIATELY with a conservative default, then refine to the
        // real runtime once the player reports it. Waiting for the player
        // first leaves a window where the attention timeout can still fire --
        // and if the YouTube API is slow, blocked, or never reaches PLAYING,
        // there would be no hold at all and the agent would talk over the
        // whole trailer. The provisional hold is the floor, not the plan.
        holdForTrailer(TRAILER_HOLD_FALLBACK_S);
        loadYouTubeApi().then(attachYouTubePlayer);
    }
}

function enableTrailerButton(video) {
    currentTrailer = video;
    elements.watchTrailerBtn.disabled = false;
}

function closeTrailer() {
    // Release first, so the agent is listening again the moment the trailer
    // goes away rather than after the server-side timeout expires.
    releaseTrailerHold();

    elements.trailerModal.classList.add('hidden');

    // Stop playback without destroying the player: destroy() removes the
    // iframe, and #trailerFrame has to survive for the next trailer.
    if (ytPlayer && typeof ytPlayer.stopVideo === 'function') {
        try { ytPlayer.stopVideo(); } catch (e) { /* player not ready */ }
    } else {
        elements.trailerFrame.src = '';
    }
}

// Utility Functions
function speakToAgent(message) {
    // In a voice-driven interface, this would trigger voice input
    // For now, we'll just log it
    console.log('Speaking to agent:', message);
}

function updateStatus(text, status) {
    if (elements.statusText) {
        elements.statusText.textContent = text;
    }
    if (elements.statusIndicator) {
        elements.statusIndicator.className = `status-pulse ${status}`;
    }
    // Only show status during connection
    if (status === 'connecting' || status === 'connected' || status === 'error') {
        document.getElementById('connectionStatus').style.display = 'flex';
    } else {
        document.getElementById('connectionStatus').style.display = 'none';
    }
}

function showLoading() {
    elements.loadingState.classList.remove('hidden');
}

function hideLoading() {
    elements.loadingState.classList.add('hidden');
}

// Display function for person search results
function displayPersonSearchResults(data) {
    clearAllDisplays();
    hideAllSections();
    
    // Move agent to corner when displaying content
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
    
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = 'People Search Results';
    elements.moviesGrid.innerHTML = '';
    elements.moviesGrid.className = 'movies-grid'; // Reset class
    
    data.results.forEach((person, index) => {
        const card = createPersonCard(person, index + 1);
        elements.moviesGrid.appendChild(card);
    });
}

// Display function for genre movies
function displayGenreMovies(data) {
    clearAllDisplays();
    hideAllSections();
    
    // Move agent to corner when displaying content
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
    
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = `${data.genre} Movies`;
    elements.moviesGrid.innerHTML = '';
    elements.moviesGrid.className = 'movies-grid'; // Reset class
    
    data.movies.forEach((movie, index) => {
        const card = createMovieCard(movie, index + 1);
        elements.moviesGrid.appendChild(card);
    });
}

// Display function for discover results
function displayDiscoverResults(data, contentType) {
    clearAllDisplays();
    hideAllSections();
    
    // Move agent to corner when displaying content
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
    
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = contentType === 'movie' ? 'Discover Movies' : 'Discover TV Shows';
    elements.moviesGrid.innerHTML = '';
    elements.moviesGrid.className = 'movies-grid'; // Reset class
    
    data.results.forEach((item, index) => {
        const card = contentType === 'movie' ? 
            createMovieCard(item, index + 1) : 
            createTVCard(item, index + 1);
        elements.moviesGrid.appendChild(card);
    });
}

// Display function for similar TV shows
function displaySimilarTV(data) {
    clearAllDisplays();
    hideAllSections();
    
    // Move agent to corner when displaying content
    if (!isContentDisplayed) {
        moveAgentToCorner();
        isContentDisplayed = true;
    }
    
    elements.searchResults.classList.remove('hidden');
    elements.searchTitle.textContent = 'Similar TV Shows';
    elements.moviesGrid.innerHTML = '';
    elements.moviesGrid.className = 'movies-grid'; // Reset class to movies grid
    
    if (data.items && data.items.length > 0) {
        data.items.forEach((show, index) => {
            const card = createTVCard(show, index + 1);
            elements.moviesGrid.appendChild(card);
        });
    } else {
        elements.moviesGrid.innerHTML = '<p class="no-results">No similar TV shows found</p>';
    }
}