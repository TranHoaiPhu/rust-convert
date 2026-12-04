import torch
from numba import njit


@njit
def dot_scale(values, weight):
    return values * weight


def score_embeddings(query, corpus):
    return torch.matmul(query, corpus.T)


def top_k_indices(scores, k=10):
    return torch.topk(scores, k).indices.tolist()
