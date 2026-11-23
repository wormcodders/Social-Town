/**
 * Instagram Dashboard - Interactive Features
 */

document.addEventListener('DOMContentLoaded', () => {
    initTabSwitching();
    initFollowButtons();
    initLikeAnimations();
    initSearch();
    initScrollAnimations();
});

/**
 * Tab Switching for Posts/Reels
 */
function initTabSwitching() {
    const tabButtons = document.querySelectorAll('.tab-btn');
    
    tabButtons.forEach(button => {
        button.addEventListener('click', () => {
            const card = button.closest('.subject-card');
            const tabGroup = button.parentElement;
            
            // Remove active class from all tabs in this card
            tabGroup.querySelectorAll('.tab-btn').forEach(btn => {
                btn.classList.remove('active');
            });
            
            // Add active class to clicked tab
            button.classList.add('active');
            
            // Add a subtle animation to the posts grid
            const postsGrid = card.querySelector('.posts-grid');
            if (postsGrid) {
                postsGrid.style.opacity = '0';
                postsGrid.style.transform = 'translateY(10px)';
                
                setTimeout(() => {
                    postsGrid.style.transition = 'opacity 0.3s ease, transform 0.3s ease';
                    postsGrid.style.opacity = '1';
                    postsGrid.style.transform = 'translateY(0)';
                }, 150);
            }
        });
    });
}

/**
 * Follow Button Toggle
 */
function initFollowButtons() {
    const followButtons = document.querySelectorAll('.btn-primary');
    
    followButtons.forEach(button => {
        button.addEventListener('click', () => {
            if (button.textContent.trim() === 'Follow') {
                button.textContent = 'Following';
                button.style.backgroundColor = 'transparent';
                button.style.color = 'var(--text-primary)';
                button.style.border = '1px solid var(--border-color)';
                
                // Show a subtle notification
                showNotification('Now following!');
            } else {
                button.textContent = 'Follow';
                button.style.backgroundColor = '';
                button.style.color = '';
                button.style.border = '';
            }
        });
    });
}

/**
 * Like Animation on Post Hover
 */
function initLikeAnimations() {
    const postThumbs = document.querySelectorAll('.post-thumb');
    
    postThumbs.forEach(thumb => {
        thumb.addEventListener('dblclick', (e) => {
            // Create heart animation
            const heart = document.createElement('div');
            heart.innerHTML = '<i class="fas fa-heart"></i>';
            heart.style.cssText = `
                position: absolute;
                top: 50%;
                left: 50%;
                transform: translate(-50%, -50%) scale(0);
                color: white;
                font-size: 4rem;
                pointer-events: none;
                z-index: 10;
                animation: heartPop 0.6s ease forwards;
            `;
            
            thumb.appendChild(heart);
            
            // Update the like count in the overlay
            const likeSpan = thumb.querySelector('.post-overlay span:first-child');
            if (likeSpan) {
                const currentLikes = parseInt(likeSpan.textContent.replace(/[^0-9]/g, ''));
                const newLikes = currentLikes + 1;
                likeSpan.innerHTML = `<i class="fas fa-heart"></i> ${formatNumber(newLikes)}`;
            }
            
            setTimeout(() => heart.remove(), 600);
        });
    });
    
    // Add heart animation keyframes
    const style = document.createElement('style');
    style.textContent = `
        @keyframes heartPop {
            0% { transform: translate(-50%, -50%) scale(0); opacity: 0; }
            50% { transform: translate(-50%, -50%) scale(1.2); opacity: 1; }
            100% { transform: translate(-50%, -50%) scale(1); opacity: 0; }
        }
    `;
    document.head.appendChild(style);
}

/**
 * Search Functionality
 */
function initSearch() {
    const searchInput = document.querySelector('.nav-search input');
    const subjectCards = document.querySelectorAll('.subject-card');
    
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            const query = e.target.value.toLowerCase().trim();
            
            subjectCards.forEach(card => {
                const name = card.querySelector('.subject-name').textContent.toLowerCase();
                const role = card.querySelector('.subject-role').textContent.toLowerCase();
                const bio = card.querySelector('.bio-text').textContent.toLowerCase();
                
                if (name.includes(query) || role.includes(query) || bio.includes(query)) {
                    card.style.display = '';
                    card.style.animation = 'fadeIn 0.3s ease';
                } else {
                    card.style.display = 'none';
                }
            });
        });
    }
}

/**
 * Scroll Reveal Animations
 */
function initScrollAnimations() {
    const observerOptions = {
        root: null,
        rootMargin: '0px',
        threshold: 0.1
    };
    
    const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                entry.target.style.opacity = '1';
                entry.target.style.transform = 'translateY(0)';
            }
        });
    }, observerOptions);
    
    document.querySelectorAll('.subject-card').forEach(card => {
        observer.observe(card);
    });
}

/**
 * Notification Helper
 */
function showNotification(message) {
    const notification = document.createElement('div');
    notification.textContent = message;
    notification.style.cssText = `
        position: fixed;
        bottom: 24px;
        left: 50%;
        transform: translateX(-50%) translateY(100px);
        background-color: var(--bg-tertiary);
        color: var(--text-primary);
        padding: 12px 24px;
        border-radius: var(--border-radius-lg);
        font-size: 0.9rem;
        font-weight: 500;
        z-index: 2000;
        box-shadow: var(--shadow-lg);
        border: 1px solid var(--border-color);
        transition: transform 0.3s ease;
    `;
    
    document.body.appendChild(notification);
    
    // Animate in
    requestAnimationFrame(() => {
        notification.style.transform = 'translateX(-50%) translateY(0)';
    });
    
    // Remove after delay
    setTimeout(() => {
        notification.style.transform = 'translateX(-50%) translateY(100px)';
        setTimeout(() => notification.remove(), 300);
    }, 2000);
}

/**
 * Format large numbers (e.g., 1200 -> 1.2K)
 */
function formatNumber(num) {
    if (num >= 1000000) {
        return (num / 1000000).toFixed(1) + 'M';
    }
    if (num >= 1000) {
        return (num / 1000).toFixed(1) + 'K';
    }
    return num.toString();
}

/**
 * Highlight Item Click Handler
 */
document.querySelectorAll('.highlight-item').forEach(item => {
    item.addEventListener('click', () => {
        if (!item.classList.contains('add-highlight')) {
            showNotification('Opening highlight...');
        } else {
            showNotification('Add new highlight');
        }
    });
});

/**
 * Message Button Handler
 */
document.querySelectorAll('.btn-secondary').forEach(btn => {
    btn.addEventListener('click', () => {
        const card = btn.closest('.subject-card');
        const name = card.querySelector('.subject-name').textContent.trim();
        showNotification(`Message ${name.split(' ')[0]}`);
    });
});

/**
 * More Options Button Handler
 */
document.querySelectorAll('.more-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        showNotification('More options');
    });
});

/**
 * Stats Click Handler
 */
document.querySelectorAll('.stat-item').forEach(stat => {
    stat.addEventListener('click', () => {
        const label = stat.querySelector('.stat-label').textContent;
        showNotification(`View ${label}`);
    });
});

/**
 * Smooth scroll for anchor links
 */
document.querySelectorAll('a[href^="#"]').forEach(anchor => {
    anchor.addEventListener('click', (e) => {
        e.preventDefault();
        const target = document.querySelector(anchor.getAttribute('href'));
        if (target) {
            target.scrollIntoView({ behavior: 'smooth' });
        }
    });
});

/**
 * Keyboard Navigation Enhancement
 */
document.addEventListener('keydown', (e) => {
    // Escape to close notifications
    if (e.key === 'Escape') {
        const notifications = document.querySelectorAll('[style*="z-index: 2000"]');
        notifications.forEach(n => n.remove());
    }
    
    // Focus search on "/"
    if (e.key === '/' && document.activeElement.tagName !== 'INPUT') {
        e.preventDefault();
        const searchInput = document.querySelector('.nav-search input');
        if (searchInput) searchInput.focus();
    }
});

console.log('🚀 Instagram Dashboard initialized');
